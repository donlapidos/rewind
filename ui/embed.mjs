// Writes dashboard_html.blood from ui/dashboard.html, so the page can be edited as plain HTML.
// Usage: node ui/embed.mjs
import { readFileSync, writeFileSync } from "node:fs";
const html = readFileSync(new URL("./dashboard.html", import.meta.url), "utf8");
if (html.includes('"##')) throw new Error('the page contains "## which would end the Blood raw string');
const out = `/// The dashboard page: one self-contained HTML file served from the binary.
/// Generated from ui/dashboard.html by ui/embed.mjs: edit that file, not this one.
namespace rewind

pub const DASHBOARD_HTML: str = r##"${html}"##
`;
writeFileSync(new URL("../dashboard_html.blood", import.meta.url), out);
console.log("wrote dashboard_html.blood", out.length, "bytes");
