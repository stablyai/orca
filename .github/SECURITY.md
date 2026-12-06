# Security Policy

> **Read this first:** Orca is built by a small 5-person team.
>
> - **No bug bounty.**
> - **We do not request or issue CVEs.**
> - **No AI-generated reports, automated scanner dumps, or batch submissions.**
> - **No private advisory / embargo theater for non-Critical bugs.**
>
> If you are looking for CVE numbers, GHSA trophies, or bounty payouts, please do not submit reports here. Reports that violate the rules below will be closed immediately without comment.

## Reporting a Vulnerability

**Please do not report exploitable High/Critical vulnerabilities through public GitHub issues, pull requests, or discussions.**

Report genuine, high-impact vulnerabilities privately through GitHub:
[**Security → Report a vulnerability**](https://github.com/stablyai/orca/security/advisories/new).

Reserve private reports strictly for **exploitable High or Critical trust-boundary vulnerabilities** where public filing would put users at immediate risk before a fix ships. For everything else — Low/Medium bugs, hardening ideas, defense-in-depth improvements, privacy/redaction tweaks, or ordinary bugs — open a normal public issue or PR.

### Strict Submission Requirements

Like the Linux kernel security policy, an untriggerable, partial, or theoretical finding is not a security bug. Every private report **must**:

- be written **concisely by a human** (direct prose, not pasted AI-generated walls of text)
- name the affected component, exact Orca release or `main` commit hash, and OS
- include a **complete, self-contained, end-to-end working reproducer** verified by you on the latest release or `main` (no source-only speculation, no partial chains, no "step X didn't reproduce")
- clearly state the **trust boundary crossed**: who the attacker is, what access they start with, and what new capability they gain that they did not already have

### Zero-Tolerance Policy for AI Slop & Advisory Farming

We have zero bandwidth to triage automated audits or CVE-farming batches. We will **immediately close without response** any report that:

- appears to be AI-generated, automated scanner output, or copy-pasted boilerplate
- lacks a complete end-to-end working reproducer on the latest release or `main`
- submits multiple minor/speculative findings in a batch or splits one root cause across multiple advisories
- falls outside our Threat Model below, or asks to negotiate CVEs, CVSS scores, or private embargoes

## Threat Model & Scope

Orca is a local-first developer workspace that intentionally runs terminals, coding agents, and Git with the local user's permissions, and connects to remote SSH hosts and paired devices the user explicitly authorizes.

### In Scope

Real trust-boundary crossings on a properly configured installation:

- **Credential boundary leaks**: Orca secrets or credentials (agent-hook tokens, pairing keys, saved MCP/provider/Git credentials) reaching a process, host, web page, or remote party that should not have them
- **Privilege / IPC / RPC boundary bypasses**: a renderer, untrusted web page, deep link, paired client with restricted scope, or remote host gaining capabilities outside its grant
- **Injection from untrusted input**: command, argument, or path injection triggered by repository content, branch names, file names, PR/issue text, or deep links (outside normal Git/build execution the user initiates)
- **Unauthenticated access**: reaching a local or network-reachable Orca service without valid authorization

### Out of Scope (Not Security Vulnerabilities)

- **Same-user local execution**: anything that requires already running code or shell commands as the same local OS user (for example: reading files owned by that user, invoking the local `orca` CLI with owner credentials, an agent inspecting or printing its own environment variables, or Git running repository-local `.git/config`/hooks). Local user-to-local user is not a privilege boundary.
- **Best-effort mitigations vs. hard guarantees**: heuristic secret scrubbers, LLM prose relayed to a Slack/Linear/GitHub channel the operator explicitly connected, or data stored in owner-only local files (`0600`). Best-effort redaction reduces accidental noise; an LLM choosing to emit text it already has access to is not a security boundary breach.
- **Non-security bugs & privacy/UX tweaks**: crashes without exploitability, diagnostic/log-redaction mismatches in user-initiated reports, or general code-hardening suggestions with no attacker. File these as normal issues or PRs.
- **Third-party software**: vulnerabilities in third-party agent CLIs, the user's own Git or SSH binaries, or upstream dependencies, unless Orca's use of them makes the problem worse. Report those to their maintainers.

## Supported Versions, CVEs, Credit & Disclosure

- **Supported versions**: Fixes land on `main` and ship in the next release. Always verify against the latest release or `main` before reporting.
- **No bug bounty**: Orca does not run a bug bounty program.
- **No CVEs**: We do **not** request or issue CVEs. We fix real vulnerabilities quickly in normal releases rather than spending engineering time on CVE administration.
- **Advisories**: We do not publish GitHub Security Advisories for routine fixes, Low/Medium bugs, or hardening. We only publish a GitHub Security Advisory (without a CVE) in the rare case of a Critical vulnerability where users must be notified to upgrade urgently.
- **Credit**: We genuinely appreciate real security research and gladly credit valid fixes via `Reported-by:` commit trailers and release notes (including named co-researchers when requested).
- **Disclosure**: We prefer fast public fixes over embargoes. Sub-Critical issues may be fixed publicly in normal PRs without an embargo window. For Critical issues, please give us a brief window to ship a fix before sharing exploit details publicly.
