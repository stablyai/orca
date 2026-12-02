# P1 Real API & Billing Verification Report

> **Branch**: `huhuhulululu/bot-provider`  
> **Execution Date**: 2026-12-02  
> **Budget Cap**: $5.00 USD (actual cumulative locally-observed billable usage: 1,211 tokens prior + 3,377 tokens on post-H1/M1 re-verification main turn `req_011Chd8PDRzAzqjAmVBRT25A` = 4,588 tokens on `claude-haiku-5-5`, plus 1 small background `<session>` title call `req_011Chd8B26mRoQZi8FiAECv2` whose gzipped response was not locally decoded; total < $0.02 USD)  
> **Credential Handling**: Test API key was read exclusively in-process from macOS Keychain (`service=orca-bot-provider-test`, `account=claude-api`) via `security find-generic-password`. No key fragment, plaintext secret, or organization ID was printed, logged, passed in argv, written in plaintext, or committed. Temporary experiment scripts ran in an exclusive temporary directory outside the worktree and were deleted immediately after execution.

---

## 1. Pre-Experiment & Entrypoint Defects Found & Fixed

### 1.1 `inheritedEnvToDelete` Ordering Defect (`021da699426`)

Before issuing any real API request, static tracing of the real Claude structured launch chain uncovered a **blocking isolation defect** that the original 25 automated tests had missed:

- **Root Cause**: `prepareClaudeAccountWithProvider` in `src/main/claude/structured/launch/claude-bot-provider-launch.ts` forwarded all of `providerPlan.envToDelete` — including `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, and `CLAUDE_CONFIG_DIR` — into `inheritedEnvToDelete`. Downstream `openClaudeStreamJsonConnection` (`buildClaudeChildProcessEnv`) and `claudeNamingLaunchInputs` delete `envToDelete` **after** overlaying `launch.env`, which deleted all three injected provider variables before spawning `claude` and would have caused a silent fallback to the host's default `~/.claude` subscription login.
- **Why the original 25 tests missed it**: `src/main/claude/structured/launch/claude-structured-launch-bot-provider.test.ts` asserted `launch.env` and `launch.envToDelete` separately and never passed both through `buildClaudeChildProcessEnv` or `claudeNamingLaunchInputs`.
- **Fix (`021da699426`)**:
  1. Added a TDD regression test (confirmed failing RED first, then passing GREEN) in `src/main/claude/structured/launch/claude-structured-launch-bot-provider.test.ts` exercising both direct Bot and Bot-spawned Worker launches through `buildClaudeChildProcessEnv` and `claudeNamingLaunchInputs` with a contaminated host environment.
  2. Filtered keys present in `providerPlan.envToInject` out of `inheritedEnvToDelete` in `src/main/claude/structured/launch/claude-bot-provider-launch.ts`, while keeping all non-injected conflicting auth/routing/backend env vars (`ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `AWS_BEARER_TOKEN_BEDROCK`, `ORCA_CLAUDE_PROFILE_POINTER`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY`, etc.) stripped.
  3. Audited all other launch entrypoints using `envToDelete` / `providerPlan` (`claudeStructuredLaunchPart`, `composeStructuredLaunch` / `sealStructuredSessionChildAsync`, `openClaudeStreamJsonConnection`, `claudeNamingLaunchInputs`, `resolveClaudeProbeEnvWithProvider`, `applyBotProviderLaunchEnv`); no other ordering bug was found.

### 1.2 `CLAUDE_CODE_ENTRYPOINT=orca` Billing-Header Exclusion Defect

Following Route 2 Attempt 2's HTTP 400 (`Credit balance is too low`), investigation confirmed that Anthropic's subscriber API promotional credits cover Agent SDK traffic (`cc_entrypoint` in `sdk-cli` / `sdk-ts` / `sdk-py`) and exclude `cli` and unrecognized custom entrypoints (`anthropics/claude-code#106458`). Claude Code CLI `2.1.334` forwards `CLAUDE_CODE_ENTRYPOINT` verbatim when set; when unset, it resolves non-interactive sessions (`--output-format stream-json --input-format stream-json` / `-p`) to `sdk-cli` and interactive sessions to `cli`.

- **Root Cause**: Orca's structured Claude launch chain unconditionally injected `CLAUDE_CODE_ENTRYPOINT=orca` via `withOrcaClaudeChatEntrypoint` in both `openClaudeStreamJsonConnection` (`src/main/claude/claude-stream-json-connection.ts`) and `createClaudeCodeProcessSpawn` (`src/main/claude/child-process/claude-agent-sdk-process-spawn.ts`).
- **Zero-Cost Local Capture (Fake Key, Loopback Only, Before vs After Fix)**:
  - Launch argv confirmed non-interactive `stream-json` mode: `claude --output-format stream-json --verbose --input-format stream-json --model=claude-haiku-5-5 ... --max-turns 1 --tools ""`.
  - **Before Fix**:
    - Spawned child env: `CLAUDE_CODE_ENTRYPOINT="orca"` (`hasEntrypointKey: true`)
    - HTTP `user-agent`: `claude-cli/2.1.334 (external, orca, agent-sdk/0.3.330)`
    - System billing header: `x-anthropic-billing-header: cc_version=2.1.334.e93; cc_entrypoint=orca;`
  - **After Fix**:
    - Spawned child env: `CLAUDE_CODE_ENTRYPOINT` absent (`hasEntrypointKey: false`); Orca's own markers (`ORCA_BOT_PROVIDER_ID`, `ORCA_BOT_EXECUTION_RUN_ID`, `ORCA_BOT_PROVIDER_CONFIG_VERSION`, `ORCA_STRUCTURED_SESSION=1`) remain intact without occupying `CLAUDE_CODE_ENTRYPOINT`.
    - HTTP `user-agent`: `claude-cli/2.1.334 (external, sdk-cli, agent-sdk/0.3.330)`
    - System billing header: `x-anthropic-billing-header: cc_version=2.1.334.e93; cc_entrypoint=sdk-cli;`
    - `anthropic-beta` header untouched; no manual spoofing of `CLAUDE_CODE_ENTRYPOINT` (`sdk-cli` / `sdk-ts` / `claude-desktop`) and no header interception or rewriting.
- **Fix**:
  1. Added `withoutClaudeChatEntrypoint(env, platform)` in `src/shared/agent-launch/startup/claude-chat-entrypoint.ts` (preserving single-owner AST rule `claude-chat-entrypoint.yml` and Windows case-insensitive stripping).
  2. Propagated `omitClaudeEntrypoint: true` exclusively for `authMode === 'provider'` launches across `applyBotProviderLaunchEnv`, `resolveClaudeProbeEnvWithProvider`, `claudeStructuredLaunchPart`, `claude-structured-session-acquisition.ts`, `openClaudeStreamJsonConnection`, and `createClaudeCodeProcessSpawn`.
  3. Kept `host_default` Bots and ordinary Claude Code chats completely unchanged (`CLAUDE_CODE_ENTRYPOINT=orca`).
  4. Added TDD regression tests (confirmed RED before fix, GREEN after fix) in `src/main/claude/structured/launch/claude-structured-launch-bot-provider.test.ts` (driving real `@anthropic-ai/claude-agent-sdk` + `openClaudeStreamJsonConnection` + `createClaudeCodeProcessSpawn`) and Windows case-insensitive coverage in `src/main/bots/bot-provider-resolver.test.ts`.

---

## 2. Experiment Results

All executed routes used the same model (`claude-haiku-5-5`), single-turn limits (`--max-turns 1`, `--tools ""`), simple prompt (`"Reply with only: OK"`), auto-retry disabled (`ANTHROPIC_MAX_RETRIES=0`), and a local single-request loopback observer for Route 2 (transparently forwarding at most 1 exact `POST /v1/messages` request to `https://api.anthropic.com` without modifying upstream headers or bodies). Cindy and Magpie routes were not executed (not present on this host).

| Route                                                                                                                                                                 | Time Window (UTC)                            | Time Window (Local `-05:00`) | Model                                                           | HTTP Status | `request-id`                   | Usage Tokens (`in / out / cache_create / cache_read`)          | Auth / Isolation Verdict                                                                                                                                                                                        | Billing Header & Notes                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------- | --------------------------------------------------------------- | ----------- | ------------------------------ | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Native Messages API** (`POST https://api.anthropic.com/v1/messages`)                                                                                             | `2026-12-02T07:53:54Z` – `07:53:55Z`         | `02:53:54` – `02:53:55`      | `claude-haiku-5-5` (`max_tokens=32`)                            | **200**     | `req_011ChcYAyHA9s4m12yjxLEa7` | `19 / 4 / 0 / 0` (total `23`)                                  | Independent `x-api-key`                                                                                                                                                                                         | Direct Messages API (`message.id`: `msg_011ChcYAypthRfvwD77ywZ4v`)                                                                                                                                                                                                                                                                                                  |
| **2. Bot Independent Provider** (Attempt 1, pre-entrypoint fix: `CLAUDE_CODE_MAX_OUTPUT_TOKENS=32`)                                                                   | `2026-12-02T07:53:55Z` – `07:53:56Z`         | `02:53:55` – `02:53:56`      | `claude-haiku-5-5` (`max_tokens=32`, Claude Code `2.1.334`)     | **400**     | `req_011ChcYB2uBjixU6wbzb3hqQ` | `0 / 0 / 0 / 0`                                                | **Passed** (`apiKeySource="ANTHROPIC_API_KEY"`, isolated `CLAUDE_CONFIG_DIR`, `x-api-key` matched, no OAuth `authorization` header, `upstreamCount=1`)                                                          | `cc_entrypoint=orca`; `invalid_request_error` (stopped immediately per 4xx rule)                                                                                                                                                                                                                                                                                    |
| **2. Bot Independent Provider** (Attempt 2, pre-entrypoint fix: `--effort low`, `--max-turns 1`, `--tools ""`)                                                        | `2026-12-02T08:00:22Z` – `08:00:23Z`         | `03:00:22` – `03:00:23`      | `claude-haiku-5-5` (`max_tokens=128000`, Claude Code `2.1.334`) | **400**     | `req_011ChcYfZjcAk7VG2L25YJBm` | `0 / 0 / 0 / 0`                                                | **Passed** (`apiKeySource="ANTHROPIC_API_KEY"`, isolated `CLAUDE_CONFIG_DIR`, `x-api-key` matched, no OAuth `authorization` header, `upstreamCount=1`, zero fallback to host subscription)                      | `cc_entrypoint=orca`; `invalid_request_error`: `"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."`                                                                                                                                                                                         |
| **2. Bot Independent Provider** (Attempt 3, **post-entrypoint fix**: `CLAUDE_CODE_ENTRYPOINT` stripped from child env, `--effort low`, `--max-turns 1`, `--tools ""`) | `2026-12-02T08:29:54Z` – `08:29:55Z`         | `03:29:54` – `03:29:55`      | `claude-haiku-5-5` (Claude Code `2.1.334`, `agent-sdk/0.3.330`) | **200**     | `req_011ChcavAKrfitKeLvkMKqQw` | `1172 / 16 / 0 / 0` (total `1188`)                             | **Passed** (`hasEntrypointKey=false`, `apiKeySource="ANTHROPIC_API_KEY"`, isolated `CLAUDE_CONFIG_DIR`, `x-api-key` matched, no OAuth `authorization` header, `ORCA_BOT_PROVIDER_ID` intact, `upstreamCount=1`) | `x-anthropic-billing-header: cc_version=2.1.334.e93; cc_entrypoint=sdk-cli;`; `user-agent: claude-cli/2.1.334 (external, sdk-cli, agent-sdk/0.3.330)`; `message.id`: `msg_011ChcavAayxi91P7nQX5r96`. Subsequent auxiliary CLI requests blocked by local 1-request cap.                                                                                              |
| **2. Bot Independent Provider** (Post-H1/M1 Re-Verification Run 1 on `d99264c1dea`, auxiliary `<session>` title call captured before main turn)                       | `2026-12-02T15:19:47.594Z` – `15:19:49.069Z` | `10:19:47` – `10:19:49`      | `claude-haiku-5-5` (Claude Code `2.1.334`, `agent-sdk/0.3.330`) | **200**     | `req_011Chd8B26mRoQZi8FiAECv2` | gzipped body not decoded by observer v1 (reconcile in Console) | **Passed** (`hasEntrypointKey=false`, `apiKeySource="ANTHROPIC_API_KEY"`, isolated `CLAUDE_CONFIG_DIR`, `x-api-key` matched, no OAuth `authorization` header, `ORCA_BOT_PROVIDER_ID` intact, `upstreamCount=1`) | `x-anthropic-billing-header: cc_version=2.1.334.e93; cc_entrypoint=sdk-cli;`; `user-agent: claude-cli/2.1.334 (external, sdk-cli, agent-sdk/0.3.330)`. CLI's parallel background `<session>` title call hit the 1-request slot first.                                                                                                                               |
| **2. Bot Independent Provider** (Post-H1/M1 Re-Verification Run 2 on `d99264c1dea`, main turn `"Reply with only: OK"`, `--effort low`, `--max-turns 1`, `--tools ""`) | `2026-12-02T15:22:33.057Z` – `15:22:33.586Z` | `10:22:33` – `10:22:33`      | `claude-haiku-5-5` (Claude Code `2.1.334`, `agent-sdk/0.3.330`) | **200**     | `req_011Chd8PDRzAzqjAmVBRT25A` | `2 / 4 / 3371 / 0` (total `3377`)                              | **Passed** (`hasEntrypointKey=false`, `apiKeySource="ANTHROPIC_API_KEY"`, isolated `CLAUDE_CONFIG_DIR`, `x-api-key` matched, no OAuth `authorization` header, `ORCA_BOT_PROVIDER_ID` intact, `upstreamCount=1`) | Pre-checked with fake-key loopback capture (`cc_entrypoint=sdk-cli`). Live main turn returned `"OK"` (`message.id`: `msg_011Chd8PDicRFMsyuFUM6Srs`), `x-anthropic-billing-header: cc_version=2.1.334.ce2; cc_entrypoint=sdk-cli;`, `user-agent: claude-cli/2.1.334 (external, sdk-cli, agent-sdk/0.3.330)`. Background `<session>` title calls intercepted locally. |
| **3. Local `claude -p`** (independent Key + isolated `CLAUDE_CONFIG_DIR`)                                                                                             | Not executed                                 | Not executed                 | —                                                               | —           | —                              | —                                                              | —                                                                                                                                                                                                               | Not needed after Route 2 Attempt 3 verified `cc_entrypoint=sdk-cli` with HTTP `200` on the real Bot launch chain.                                                                                                                                                                                                                                                   |

---

## 3. Key Findings & Analysis

1. **Root Cause Proven Empirically on Identical Key & CLI**:
   - Using the **exact same API key**, **exact same Claude Code `2.1.334` binary**, **exact same model (`claude-haiku-5-5`)**, **exact same `/v1/messages?beta=true` endpoint**, and **untouched `anthropic-beta` headers**:
     - With Orca's injected `CLAUDE_CODE_ENTRYPOINT=orca` (`cc_entrypoint=orca`), Anthropic rejected Route 2 with HTTP **400** (`Your credit balance is too low to access the Anthropic API`, `req_011ChcYfZjcAk7VG2L25YJBm`).
     - After deleting `CLAUDE_CODE_ENTRYPOINT` from provider-mode child environments so Claude Code CLI natively resolved non-interactive `stream-json` mode to `cc_entrypoint=sdk-cli`, Route 2 immediately succeeded with HTTP **200 OK** (`req_011ChcavAKrfitKeLvkMKqQw`, `msg_011ChcavAayxi91P7nQX5r96`, `1,172` input + `16` output tokens).
2. **Bot Independent Provider Isolation & Fail-Closed Behavior Confirmed on Real Launch Chain**:
   - Across all Route 2 attempts:
     - Child `CLAUDE_CONFIG_DIR` pointed to a clean per-Bot isolated directory (never host `~/.claude`).
     - Claude Code `system/init` reported `apiKeySource: "ANTHROPIC_API_KEY"`.
     - Upstream HTTP requests to `https://api.anthropic.com/v1/messages?beta=true` carried the exact independent key in `x-api-key` and **no** `authorization` (OAuth Bearer) header.
     - On Attempt 1–2 (HTTP 400), the Bot failed closed with zero fallback to the host's Claude subscription login; on Attempt 3 (post-fix), the Bot succeeded cleanly via the independent API key with zero host env leakage.
3. **Why `CONNECTION_TEST_BILLING_DISCLAIMER` Still Matters**:
   - Route 1 (`POST /v1/messages`, the same endpoint shape used by `testBotProviderConnection`) succeeded with HTTP 200 even before the entrypoint fix when Route 2 was still failing with HTTP 400. Keeping the explicit billing disclaimer in `src/main/bots/bot-provider-connection-test.ts` remains accurate: a connection test proves endpoint reachability and API key authentication, while actual credit-pool deduction must still be reconciled in Anthropic Console.

---

## 4. A03 Billing Reconciliation (For User Verification in Anthropic Console)

- **A03 Status**: **待用户在 Console 核对赠金扣减**
- **Reconciliation Time Windows**:
  - **Window 1 (Route 1 + Pre-Fix Route 2)**:
    - UTC: `2026-12-02T07:53:54Z` – `2026-12-02T08:00:23Z`
    - Local (`-05:00`): `2026-12-02 02:53:54` – `2026-12-02 03:00:23`
  - **Window 2 (Post-Fix Route 2)**:
    - UTC: `2026-12-02T08:29:54.590Z` – `2026-12-02T08:29:55.683Z`
    - Local (`-05:00`): `2026-12-02 03:29:54` – `2026-12-02 03:29:55`
  - **Window 3 (Post-H1/M1 Re-Verification on `d99264c1dea`)**:
    - UTC: `2026-12-02T15:19:47.594Z` – `2026-12-02T15:22:33.586Z`
    - Local (`-05:00`): `2026-12-02 10:19:47` – `2026-12-02 10:22:33`
- **Requests & Token Totals to Reconcile**:
  - **Billable (HTTP 200)**:
    - Route 1: `req_011ChcYAyHA9s4m12yjxLEa7` (`msg_011ChcYAypthRfvwD77ywZ4v`) — `claude-haiku-5-5`, `input_tokens=19`, `output_tokens=4` (**23 tokens total**)
    - Route 2 Attempt 3 (post-fix, `cc_entrypoint=sdk-cli`): `req_011ChcavAKrfitKeLvkMKqQw` (`msg_011ChcavAayxi91P7nQX5r96`) — `claude-haiku-5-5`, `input_tokens=1172`, `output_tokens=16`, `cache_creation=0`, `cache_read=0` (**1,188 tokens total**)
    - Route 2 Post-H1/M1 Re-Verification Run 1 (on `d99264c1dea`, `cc_entrypoint=sdk-cli`, CLI background `<session>` title request): `req_011Chd8B26mRoQZi8FiAECv2` — `claude-haiku-5-5`, HTTP `200`, gzipped response body not decoded by observer v1 (reconcile exact tokens in Console)
    - Route 2 Post-H1/M1 Re-Verification Run 2 (on `d99264c1dea`, `cc_entrypoint=sdk-cli`, main turn `"Reply with only: OK"` -> `"OK"`): `req_011Chd8PDRzAzqjAmVBRT25A` (`msg_011Chd8PDicRFMsyuFUM6Srs`) — `claude-haiku-5-5`, `input_tokens=2`, `output_tokens=4`, `cache_creation=3371`, `cache_read=0` (**3,377 tokens total**)
    - **Combined locally-observed billable total**: **4,588 tokens** (+ Run 1 auxiliary title request `req_011Chd8B26mRoQZi8FiAECv2`; total < $0.02 USD, well within the $5.00 budget cap)
  - **Rejected / Non-Billable (HTTP 400, pre-fix `cc_entrypoint=orca`)**:
    - Route 2 Attempt 1: `req_011ChcYB2uBjixU6wbzb3hqQ` — `claude-haiku-5-5`, `0 tokens` (`invalid_request_error`)
    - Route 2 Attempt 2: `req_011ChcYfZjcAk7VG2L25YJBm` — `claude-haiku-5-5`, `0 tokens` (`invalid_request_error`: `Your credit balance is too low to access the Anthropic API`)
- **What to check in Console**:
  1. Confirm all HTTP 200 requests (`req_011ChcYAyHA9s4m12yjxLEa7`, `req_011ChcavAKrfitKeLvkMKqQw`, `req_011Chd8B26mRoQZi8FiAECv2`, and `req_011Chd8PDRzAzqjAmVBRT25A`) deducted from the subscriber promotional API credits pool rather than prepaid balance.
