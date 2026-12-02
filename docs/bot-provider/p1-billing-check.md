# P1 Real API & Billing Verification Report

> **Branch**: `huhuhulululu/bot-provider`  
> **Execution Date**: 2026-12-02  
> **Budget Cap**: $5.00 USD (actual billable usage: 23 tokens on `claude-haiku-5-5`, < $0.001 USD)  
> **Credential Handling**: Test API key was read exclusively in-process from macOS Keychain (`service=orca-bot-provider-test`, `account=claude-api`) via `security find-generic-password`. No key fragment, plaintext secret, or organization ID was printed, logged, passed in argv, written in plaintext, or committed. Temporary experiment scripts ran in an exclusive temporary directory outside the worktree and were deleted immediately after execution.

---

## 1. Pre-Experiment Defect Found & Fixed (`021da699426`)

Before issuing any real API request, static tracing of the real Claude structured launch chain uncovered a **blocking isolation defect** that the original 25 automated tests had missed:

- **Root Cause**: `prepareClaudeAccountWithProvider` in `src/main/claude/structured/launch/claude-bot-provider-launch.ts` forwarded all of `providerPlan.envToDelete` — including `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, and `CLAUDE_CONFIG_DIR` — into `inheritedEnvToDelete`. Downstream `openClaudeStreamJsonConnection` (`buildClaudeChildProcessEnv`) and `claudeNamingLaunchInputs` delete `envToDelete` **after** overlaying `launch.env`, which deleted all three injected provider variables before spawning `claude` and would have caused a silent fallback to the host's default `~/.claude` subscription login.
- **Why the original 25 tests missed it**: `src/main/claude/structured/launch/claude-structured-launch-bot-provider.test.ts` asserted `launch.env` and `launch.envToDelete` separately and never passed both through `buildClaudeChildProcessEnv` or `claudeNamingLaunchInputs`.
- **Fix (`021da699426`)**:
  1. Added a TDD regression test (confirmed failing RED first, then passing GREEN) in `src/main/claude/structured/launch/claude-structured-launch-bot-provider.test.ts` exercising both direct Bot and Bot-spawned Worker launches through `buildClaudeChildProcessEnv` and `claudeNamingLaunchInputs` with a contaminated host environment.
  2. Filtered keys present in `providerPlan.envToInject` out of `inheritedEnvToDelete` in `src/main/claude/structured/launch/claude-bot-provider-launch.ts`, while keeping all non-injected conflicting auth/routing/backend env vars (`ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `AWS_BEARER_TOKEN_BEDROCK`, `ORCA_CLAUDE_PROFILE_POINTER`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY`, etc.) stripped.
  3. Audited all other launch entrypoints using `envToDelete` / `providerPlan` (`claudeStructuredLaunchPart`, `composeStructuredLaunch` / `sealStructuredSessionChildAsync`, `openClaudeStreamJsonConnection`, `claudeNamingLaunchInputs`, `resolveClaudeProbeEnvWithProvider`, `applyBotProviderLaunchEnv`); no other ordering bug was found.

---

## 2. Experiment Results

All executed routes used the same model (`claude-haiku-5-5`), single-turn limits (`--max-turns 1`, `--tools ""`), simple prompt, auto-retry disabled (`ANTHROPIC_MAX_RETRIES=0`), and a local single-request loopback observer for Route 2 (transparently forwarding to `https://api.anthropic.com` so exact upstream status codes, `request-id`s, `x-api-key` presence, absence of OAuth `authorization` headers, and hard 1-request capping could be verified without modifying upstream traffic). Cindy and Magpie routes were not executed (not present on this host).

| Route                                                                                                                                                          | Time Window (UTC)                    | Time Window (Local `-05:00`) | Model                                                           | HTTP Status | `request-id`                   | Usage Tokens (`in / out / cache_create / cache_read`) | Auth / Isolation Verdict                                                                                                                                                                   | Error Type & Notes                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ---------------------------- | --------------------------------------------------------------- | ----------- | ------------------------------ | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Native Messages API** (`POST https://api.anthropic.com/v1/messages`)                                                                                      | `2026-12-02T07:53:54Z` – `07:53:55Z` | `02:53:54` – `02:53:55`      | `claude-haiku-5-5` (`max_tokens=32`)                            | **200**     | `req_011ChcYAyHA9s4m12yjxLEa7` | `19 / 4 / 0 / 0` (total `23`)                         | Independent `x-api-key`                                                                                                                                                                    | None (`message.id`: `msg_011ChcYAypthRfvwD77ywZ4v`)                                                                                                                                                                                                                 |
| **2. Bot Independent Provider** (Attempt 1: `claudeStructuredLaunchPart` → `openClaudeStreamJsonConnection`, `CLAUDE_CODE_MAX_OUTPUT_TOKENS=32`)               | `2026-12-02T07:53:55Z` – `07:53:56Z` | `02:53:55` – `02:53:56`      | `claude-haiku-5-5` (`max_tokens=32`, Claude Code `2.1.334`)     | **400**     | `req_011ChcYB2uBjixU6wbzb3hqQ` | `0 / 0 / 0 / 0`                                       | **Passed** (`apiKeySource="ANTHROPIC_API_KEY"`, isolated `CLAUDE_CONFIG_DIR`, `x-api-key` matched, no OAuth `authorization` header, `upstreamCount=1`)                                     | `invalid_request_error` (stopped immediately per 4xx rule; initially suspected conflict between `CLAUDE_CODE_MAX_OUTPUT_TOKENS=32` and Claude Code `2.1.334` adaptive thinking; full error message captured in Attempt 2 below)                                     |
| **2. Bot Independent Provider** (Attempt 2, coordinator-approved rerun without `CLAUDE_CODE_MAX_OUTPUT_TOKENS`, `--effort low`, `--max-turns 1`, `--tools ""`) | `2026-12-02T08:00:22Z` – `08:00:23Z` | `03:00:22` – `03:00:23`      | `claude-haiku-5-5` (`max_tokens=128000`, Claude Code `2.1.334`) | **400**     | `req_011ChcYfZjcAk7VG2L25YJBm` | `0 / 0 / 0 / 0`                                       | **Passed** (`apiKeySource="ANTHROPIC_API_KEY"`, isolated `CLAUDE_CONFIG_DIR`, `x-api-key` matched, no OAuth `authorization` header, `upstreamCount=1`, zero fallback to host subscription) | `invalid_request_error`: `"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."` (CLI result: `"Credit balance is too low"`). Stopped immediately per stop-on-4xx / insufficient-balance rule. |
| **3. Local `claude -p`** (independent Key + isolated `CLAUDE_CONFIG_DIR`)                                                                                      | Not executed                         | Not executed                 | —                                                               | —           | —                              | —                                                     | —                                                                                                                                                                                          | **Skipped per stop-on-4xx / insufficient-balance rule** after Route 2 returned HTTP 400 (`Credit balance is too low`).                                                                                                                                              |

---

## 3. Key Findings & Analysis

1. **Bot Independent Provider Isolation & Fail-Closed Behavior Confirmed on Real Launch Chain**:
   - After fixing `021da699426`, Route 2 ran the full Bot structured launch path (`BotProviderStore` → `BotProviderCredentialStore` → `createBotProviderSessionResolver` → `claudeStructuredLaunchPart` → `openClaudeStreamJsonConnection` → real `claude` 2.1.334).
   - Both attempts proved:
     - Child `CLAUDE_CONFIG_DIR` pointed to a clean per-Bot isolated directory (never host `~/.claude`).
     - Claude Code `system/init` reported `apiKeySource: "ANTHROPIC_API_KEY"`.
     - Upstream HTTP request to `https://api.anthropic.com/v1/messages?beta=true` carried the exact independent Key in `x-api-key` and **no** `authorization` (OAuth Bearer) header.
     - Even when Anthropic rejected the request with HTTP 400 (`Credit balance is too low`), the Bot **failed closed** with zero fallback to the host's Claude subscription login.
2. **Diagnostic Note on Attempt 1 vs Attempt 2 HTTP 400**:
   - Attempt 1 (`req_011ChcYB2uBjixU6wbzb3hqQ`) did not log `error.message`; local zero-cost inspection with a fake key showed Claude Code `2.1.334` attaches `thinking: { type: "adaptive", display: "omitted" }` to `claude-haiku-5-5` (ignoring `CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING=1`, `MAX_THINKING_TOKENS=0`, and `--settings '{"alwaysThinkingEnabled":false}'`), which initially suggested a conflict with `CLAUDE_CODE_MAX_OUTPUT_TOKENS=32`.
   - With coordinator approval, Attempt 2 removed `CLAUDE_CODE_MAX_OUTPUT_TOKENS` (using `--effort low`, `--max-turns 1`, `--tools ""`, prompt `"Reply with only: OK"`) and captured the exact upstream `error.message`: `"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."`
   - Thus, the real blocker on Route 2 was **not** auth failure or a parameter bug, but an upstream **credit balance rejection** on the Claude Code request path — despite the **exact same API Key** succeeding with **HTTP 200** on Route 1 (native `POST /v1/messages`) 1 second before Attempt 1.
3. **Why `CONNECTION_TEST_BILLING_DISCLAIMER` Matters**:
   - Route 1 (`POST /v1/messages`, the same endpoint shape used by `testBotProviderConnection`) returned HTTP 200 on this key, whereas Route 2 (real Claude Code session to `POST /v1/messages?beta=true` with `claude-code-20250219` headers and larger prompt/output reservation) returned HTTP 400 `Credit balance is too low`.
   - This empirically validates the explicit billing disclaimer in `src/main/bots/bot-provider-connection-test.ts`: a `200 OK` connection test confirms endpoint reachability and API key authentication only; it does **not** guarantee that promotional API credits cover Claude Code / Agent SDK sessions.

---

## 4. A03 Billing Reconciliation (For User Verification in Anthropic Console)

- **A03 Status**: **待用户在 Console 核对赠金扣减**
- **Reconciliation Time Window**:
  - UTC: `2026-12-02T07:53:54Z` – `2026-12-02T08:00:23Z`
  - Local (`-05:00`): `2026-12-02 02:53:54` – `2026-12-02 03:00:23`
- **Requests & Token Totals to Reconcile**:
  - **Billable (HTTP 200)**:
    - Route 1: `req_011ChcYAyHA9s4m12yjxLEa7` — `claude-haiku-5-5`, `input_tokens=19`, `output_tokens=4` (**23 tokens total**)
  - **Rejected / Non-Billable (HTTP 400)**:
    - Route 2 Attempt 1: `req_011ChcYB2uBjixU6wbzb3hqQ` — `claude-haiku-5-5`, `0 tokens` (`invalid_request_error`)
    - Route 2 Attempt 2: `req_011ChcYfZjcAk7VG2L25YJBm` — `claude-haiku-5-5`, `0 tokens` (`invalid_request_error`: `Your credit balance is too low to access the Anthropic API`)
- **What to check in Console**:
  1. Confirm whether Route 1 (`req_011ChcYAyHA9s4m12yjxLEa7`, 19 input + 4 output tokens) deducted from promotional API credits or prepaid balance.
  2. Check why the same API key was rejected with `Credit balance is too low` on Route 2 (Claude Code `/v1/messages?beta=true`) — e.g., promotional credit eligibility excluding Claude Code traffic vs. insufficient remaining credit balance for Claude Code's request envelope.
