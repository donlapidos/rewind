# ◀◀ rewind

**A flight recorder for AI agents.** Rewind records every model call and tool call an agent makes,
replays any run offline in milliseconds, pinpoints the exact step where a prompt change alters
behavior, and breaks runs on purpose to prove the agent survives API overloads and network failures.

![The Rewind dashboard playing back a recorded incident: the job board timed out on one role, and the agent's saved shortlist scores that role 9/10 with invented requirements, highlighted in red](docs/dashboard.jpg)

## Learn it by fixing a bug (two minutes, no API key)

`rewind serve` opens on **the incident**: a recorded job-scout run that went wrong. The job board timed
out on one role, the agent never read it, and it scored it 9/10 anyway with requirements it made up.
The dashboard plays the run back like video, step by step, with the failure flagged on the timeline.
You find the bad step, add one line to the agent's instructions, rerun it, and watch the two runs
split at the exact step where your fix changed its decision. Then you storm-test the fix: 30 replays
with random outages, each one checked against the original answer.

![Before and after side by side: the original shortlist invents a 9/10 score, the fixed run flags the role it could not read. On the timeline the fix track forks off in orange at the step where the new instructions took effect](docs/divergence.jpg)

## The problem

AI agents are hard to test because no two runs are alike. The model is nondeterministic, tools hit
live APIs, and failures (a 529 overload, a dropped connection) happen at random. So when an agent
misbehaves in production you usually can't reproduce it, when you edit a prompt you can't tell
what changed, and you only find out how the agent handles an outage when there is one.

## What Rewind does

| | |
|---|---|
| **● Record** | Every effect (each model request/response and tool input/output) is written to a trace file as it happens. |
| **◀◀ Replay** | Re-run a recorded run from its tape: the agent code runs for real, but the model and tools are answered from the recording. No API calls, no cost, ~20 ms. |
| **⑂ Divergence** | Change the prompt (or the code) and replay. The tape only answers requests it has seen, so Rewind shows the exact call where behavior forks, with a line diff of what changed. |
| **⚡ Chaos** | Replay under seeded fault plans that inject 529 overloads and connection resets, and check the run still ends exactly the same way. 50 plans run in about 0.1 s. |

![A storm test: 30 replays of the fixed run, each lane counting injected outages and retries, all 30 giving the same answer in 23 ms with no AI calls](docs/results.jpg)

## Try it (no API key needed)

```sh
blood build rewind.main -o rewind.exe

rewind story                     # record the incident: a run that goes wrong, to fix in the dashboard
rewind demo                      # record a scripted job-scout run with injected faults
rewind replay <run-id>           # IDENTICAL: 10 effects served from tape, 0 API calls
rewind chaos <run-id> --seeds 50 # 50/50 fault plans reproduced the original run exactly
rewind replay <run-id> --system "You are a job scout. Only consider remote roles."
                                 # DIVERGED at effect 0, with the changed line
rewind serve                     # dashboard at http://localhost:7777
```

## The demo agent: a job scout

The bundled agent is a real tool-using Claude agent. It reads your resume, searches public Greenhouse
job boards, opens the most promising roles, scores each match with the requirements it meets and the
gaps, drafts a short note to the hiring team, and saves a Markdown shortlist.

```sh
rewind boards anthropic,figma --keyword engineer   # check board names (no key needed)
cp resume.example.md resume.md                     # then edit it
export ANTHROPIC_API_KEY=...                       # or any provider below
rewind scout --boards anthropic,figma --focus "AI engineering" --top 5
rewind scout --boards anthropic --chaos 7          # record a live run with faults injected
```

### Any model provider

Rewind uses whichever key is set, or the one `--provider` names:

| Provider | Key | Example |
|---|---|---|
| Anthropic (default model `claude-opus-5-5`) | `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` | `rewind scout --boards figma` |
| OpenAI | `OPENAI_API_KEY` | `rewind scout --boards figma --provider openai --model <model>` |
| OpenRouter (hundreds of models) | `OPENROUTER_API_KEY` | `--provider openrouter --model <vendor/model>` |
| Google Gemini | `GEMINI_API_KEY` | `--provider gemini --model <model>` |
| Groq | `GROQ_API_KEY` | `--provider groq --model <model>` |
| Ollama (local, free, no key) | none | `--provider ollama --model <model>` |
| Any OpenAI-compatible server | `REWIND_API_KEY` (optional) | `--provider custom --base-url http://localhost:1234/v1 --model <model>` |

The agent and the tape always speak one format (the Claude Messages API). `Model.OpenAICompat`
translates to and from Chat Completions *below* the recorder, so a run recorded with any provider
replays, diverges and chaos-tests the same way, and replay never needs that provider's key.

Every live run is recorded, so you can replay it, chaos-test it, and compare prompt changes against it
offline afterwards.

## Use it from Claude (MCP)

`rewind mcp` serves the runs folder over the Model Context Protocol, with four tools:
`list_runs`, `show_run`, `replay_run` (optionally with chaos or a new system prompt) and `chaos_sweep`.

```sh
claude mcp add rewind -- /path/to/rewind.exe mcp
```

Then ask Claude things like *"replay my last job-scout run with a stricter prompt and tell me where it diverges"*.

## How it works

The agent never talks to the outside world directly. The model and the tools are **services**, and
what they do depends on which **layers** are provided around the run. In Blood, a function lists the
services it uses in its signature, and the compiler checks that every caller provides them:

```blood
pub fn run_agent(spec: AgentSpec) -> Outcome needs { Model, Tools, Journal, std.sys.Clock }
```

The same `run_agent` then runs live, from a tape, or under chaos, with no flags inside it:

```blood
// live, recorded
provide { Journal.Tape([], path), Model.Anthropic(cred), Model.Taped, Tools.Scout(..), Tools.Taped, .. }

// offline replay: anything the tape can't answer fails instead of calling out
provide { Journal.Tape(recorded, path), Model.Offline, Model.Taped, Tools.Offline, Tools.Taped, .. }

// chaos: the Flaky layers inject faults above the tape; the retry policy has to absorb them
provide { .., Chaos.Seeded(seed, 40), Model.Offline, Model.Taped, Model.Flaky, Tools.Offline, Tools.Taped, Tools.Flaky }
```

- **`Model.Taped` / `Tools.Taped`** fingerprint each request (xxHash64 of its exact JSON). If the next
  effect on the tape has the same fingerprint, they serve it; if not, they record a `diverged` event,
  stop serving the tape, and fall through to the layer below.
- **`Model.Flaky` / `Tools.Flaky`** fail calls the way real infrastructure does. `Chaos.Seeded` picks
  where, reproducibly, and never more than twice in a row at one site.
- **The retry policy** (exponential backoff, at most 3 retries) handles overloads, rate limits, server
  errors and network drops. Replays run on a virtual clock, so backoff costs no real time.
- **Traces** are JSON Lines, one event per line: `run_start`, `model`, `tool`, `fault`, `retry`,
  `diverged`, `run_end`. The dashboard follows a live run by re-reading its file.

### Tested properties

`blood test` runs the suite (20 tests). The core claims are tests, not demos:

- a recorded run replays offline with every effect served from the tape and zero live calls
- changing the system prompt makes replay report divergence at effect 0
- **for any chaos seed, a run with injected faults still matches its recording** (a property test;
  `blood test -k survives --seeds 500` checks 500 fault plans)
- traces survive a JSON Lines round trip
- a run recorded through an OpenAI-style provider replays offline exactly and survives a chaos sweep
- the incident replays identically; a prompt that says what to do when a tool fails stops the
  invented score, and an unrelated prompt change does not

## Layout

| File | What it holds |
|---|---|
| `core.blood` | The `Event` trace format, fingerprints, JSON helpers, run comparison |
| `journal.blood` | The `Journal` service and its tape layer |
| `effects.blood` | `Model` and `Tools` services; the `Taped`, `Flaky`, `Offline`, `Script` layers; `Chaos` |
| `agent.blood` | The tool-use loop and the retry policy |
| `anthropic.blood` | `Model.Anthropic`: Claude over the Messages API |
| `providers.blood` | `Model.OpenAICompat` and `Model.Live`: OpenAI, OpenRouter, Gemini, Groq, Ollama and other OpenAI-compatible APIs |
| `jobscout.blood` | The job-scout tools (Greenhouse public API) and prompt |
| `store.blood` | Runs on disk, summaries, `replay_run` |
| `dashboard.blood` | The local web dashboard's HTTP API |
| `ui/dashboard.html` | The dashboard page; `node ui/embed.mjs` writes it into `dashboard_html.blood` |
| `story.blood` | The incident: a canned, prompt-aware run that goes wrong, for learning Rewind by fixing it |
| `mcp_server.blood` | The MCP server |
| `main.blood` | The CLI |
| `demo.blood` | The scripted demo (canned model and tools) |

About 2,700 lines of Blood. The build is a single ~2 MB native binary with the dashboard embedded.

## Built with Blood

Rewind is written in [Blood](https://github.com/anomalyco/blood), a new compiled language. Its
**services and layers** (effects tracked in function signatures and swapped at the call site) are
what make record, replay and chaos possible without mocks or global state, and its ownership checker
caught several use-after-move bugs while this was being written.

Caveats: Blood is pre-alpha, and its TLS (used for the HTTPS calls) is unaudited. Use an API key with
a low spending limit for live runs.

## License

MIT
