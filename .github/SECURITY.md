# Security Policy

## Reporting a Vulnerability

**Please do not report exploitable security vulnerabilities through public GitHub issues, pull requests, or discussions.**

Report them privately through GitHub:
[**Security → Report a vulnerability**](https://github.com/stablyai/orca/security/advisories/new).
Only you and the maintainers can see the report.

Reserve private security advisories for real trust-boundary vulnerabilities where public filing would put users at risk before a fix ships. For hardening ideas, defense-in-depth improvements, privacy/redaction tweaks, or ordinary bugs with no attacker, please open a normal public issue or PR instead — public review and CI produce faster, better fixes.

### What Every Report Must Include

Like the Linux kernel security policy, an untriggerable or theoretical finding is not a security bug. Please include:

- the affected component (desktop app, CLI, `orca serve`, SSH relay, mobile app/pairing, runtime RPC, browser pane, agent hooks, Orca Cloud relay)
- the exact Orca version or commit hash on `main`, and the operating system
- a **minimal, working reproducer** verified on the latest release or `main` (no source-only speculation or unverified chains)
- the **trust boundary crossed**: who the attacker is, what access they start with, and what new capability they gain that they did not already have

### AI-Assisted Reports

Using AI tools during research is fine, provided **you** personally verify the bug against a current build, confirm it crosses a real trust boundary in our threat model below, and write a brief, direct report in your own words. Please do not paste long AI-generated walls of prose or split minor hardening suggestions into multiple separate advisories. Reports that lack a verified reproducer or ignore the threat model below will be closed quickly.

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

## Supported Versions, CVEs & Disclosure

- **Supported versions**: Fixes land on `main` and ship in the next release. Verify against the latest release or `main` before reporting.
- **No bug bounty**: Orca does not currently run a paid bug bounty program.
- **CVE & advisory policy**: We publish advisories and issue CVEs only for confirmed vulnerabilities that cross a real trust boundary in our threat model. We do not issue CVEs for defense-in-depth hardening, out-of-scope findings, or theoretical reports.
- **Disclosure**: We prefer fast, practical fixes over long embargoes. Please give maintainers a reasonable window to ship a fix before sharing exploit details publicly; once a confirmed vulnerability fix ships, we will publish the advisory with reporter credit if requested.
