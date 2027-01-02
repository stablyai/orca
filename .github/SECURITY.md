# Security Policy

## Reporting a Vulnerability

**Please do not report exploitable vulnerabilities through public GitHub issues, pull requests, or discussions.**

Report vulnerabilities privately through GitHub:
[**Security → Report a vulnerability**](https://github.com/stablyai/orca/security/advisories/new).

Reserve private reports for exploitable trust-boundary vulnerabilities where public filing would put users at risk before a fix ships. For hardening suggestions, defense-in-depth improvements, or non-security bugs, please open a normal public issue or pull request.

### Required Information

Every report should be concise and cover **one issue per advisory** (please do not bundle unrelated findings into a single report). Include:

- The affected component (desktop app, CLI, `orca serve`, SSH relay, mobile app/pairing, runtime RPC, browser pane, agent hooks, or Orca Cloud relay)
- The exact Orca release version or `main` commit hash, and operating system
- A complete, self-contained, end-to-end reproducer verified against the running app or CLI on the latest release or `main` (unit tests that mock internal helpers or bypass outer UI/RPC checks do not demonstrate reachability)
- The trust boundary crossed: who the attacker is, what access they start with, and what capability they gain

AI-assisted research is welcome when a researcher personally verifies the complete reproducer end to end against a running build and confirms it crosses a trust boundary in our threat model below. Reports that bundle unrelated issues, rely only on mocked unit tests, omit a working end-to-end reproducer, or fall outside the threat model may be closed without follow-up.

## Threat Model & Scope

Orca is a local-first developer workspace that intentionally runs terminals, coding agents, and Git with the local user's permissions, and connects to remote SSH hosts and paired devices the user explicitly authorizes.

### In Scope

Real trust-boundary crossings on a properly configured installation:

- **Credential boundary leaks**: Orca secrets or credentials (agent-hook tokens, pairing keys, saved MCP/provider/Git credentials) reaching a process, host, web page, or remote party that should not have them
- **Privilege / IPC / RPC boundary bypasses**: a renderer, untrusted web page, deep link, paired client with restricted scope, or remote host gaining capabilities outside its grant
- **Injection from untrusted input**: command, argument, or path injection triggered by repository content, branch names, file names, PR/issue text, or deep links (outside normal Git/build execution the user initiates)
- **Unauthenticated access**: reaching a local or network-reachable Orca service without valid authorization

### Out of Scope

- **Same-user local execution**: anything that requires already running code or shell commands as the same local OS user (for example: reading files owned by that user, invoking the local `orca` CLI with owner credentials, an agent inspecting or printing its own environment variables, or Git running repository-local `.git/config`/hooks). Local user-to-local user is not a privilege boundary.
- **Best-effort mitigations vs. hard guarantees**: heuristic secret scrubbers, LLM prose relayed to a Slack/Linear/GitHub channel the operator explicitly connected, or data stored in owner-only local files (`0600`). Best-effort redaction reduces accidental noise; an LLM choosing to emit text it already has access to is not a security boundary breach.
- **Non-security bugs & privacy/UX tweaks**: crashes without exploitability, diagnostic/log-redaction mismatches in user-initiated reports, or general code-hardening suggestions with no attacker. File these as normal issues or PRs.
- **Third-party software**: vulnerabilities in third-party agent CLIs, the user's own Git or SSH binaries, or upstream dependencies, unless Orca's use of them makes the problem worse. Report those to their maintainers.

## Supported Versions, Advisories & Disclosure

- **Supported versions**: Fixes land on `main` and ship in the next release. Verify against the latest release or `main` before reporting.
- **Bug bounties**: While we appreciate security research, Orca does not currently run a bug bounty program.
- **CVEs**: Orca does not request or assign CVEs.
- **Advisories**: Published GitHub Security Advisories are reserved for Critical vulnerabilities that require urgent user notification to upgrade. Confirmed High, Medium, and Low fixes land in normal releases without publishing a separate advisory or requesting a CVE.
- **Credit**: Confirmed fixes are credited in commit trailers (`Reported-by:`) and release notes, including named co-researchers when requested.
- **Disclosure**: We prioritize fast fixes over extended embargoes. Non-Critical issues may be fixed in normal pull requests without an embargo window; for Critical vulnerabilities, please allow a reasonable window for a release containing the fix to ship before publishing exploit details.
