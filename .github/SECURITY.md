# Security Policy

> **Please note before submitting:**
>
> - **No bug bounty program.**
> - **We do not request or issue CVEs.**
> - **We do not publish GitHub Security Advisories for routine fixes, Low/Medium bugs, or hardening.**
> - **Every private report must include a complete, human-verified, end-to-end working reproducer against the latest release or `main`.** Reports that do not meet these requirements will be closed without comment.

## Reporting a Vulnerability

**Please do not report exploitable High or Critical vulnerabilities through public GitHub issues, pull requests, or discussions.**

Report genuine, high-impact vulnerabilities privately through GitHub:
[**Security → Report a vulnerability**](https://github.com/stablyai/orca/security/advisories/new).

Reserve private security reports strictly for **exploitable High or Critical trust-boundary vulnerabilities** where public filing would put users at immediate risk before a fix ships. For Low/Medium issues, hardening ideas, defense-in-depth improvements, privacy/redaction tweaks, or ordinary bugs, please open a normal public issue or pull request.

### Submission Requirements

Like the Linux kernel security policy, an untriggerable, partial, or theoretical finding is not a security vulnerability. Every private report must:

- be written concisely in your own words (not pasted walls of generated text)
- identify the affected component, exact Orca release or `main` commit hash, and operating system
- include a **complete, self-contained, end-to-end working reproducer** verified on the latest release or `main` (no source-only speculation, partial chains, or unverified steps)
- clearly describe the **trust boundary crossed**: who the attacker is, what access they start with, and what new capability they gain that they did not already have

### AI-Assisted Research

Using AI tools during security research is acceptable **only** when a human researcher personally reproduces the full exploit end-to-end against a current build, confirms it crosses a real trust boundary in our threat model below, and submits a concise, direct report.

We will immediately close without comment any report that:

- consists of unverified automated scanner output or unverified AI-generated text
- omits a complete end-to-end working reproducer on the latest release or `main`
- submits batches of minor or speculative findings, or splits one root cause across multiple advisories
- falls outside the threat model below, or requests CVE assignment, CVSS negotiation, or private embargoes for non-Critical issues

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
- **No bug bounty**: Orca does not run a paid bug bounty program.
- **No CVEs**: Orca does **not** request or issue CVEs. We prioritize shipping fast fixes in normal releases rather than CVE administration.
- **Advisories**: We do not publish GitHub Security Advisories for routine fixes, Low/Medium bugs, or hardening. We only publish a GitHub Security Advisory (without a CVE) in the rare case of a Critical vulnerability where users must be notified to upgrade urgently.
- **Credit**: We appreciate responsible security research and gladly credit valid fixes via `Reported-by:` commit trailers and release notes (including named co-researchers when requested).
- **Disclosure**: We prefer fast public fixes over lengthy embargoes. Non-Critical issues may be fixed publicly in normal pull requests without an embargo window. For Critical issues, please allow a brief window to ship a fix before sharing exploit details publicly.
