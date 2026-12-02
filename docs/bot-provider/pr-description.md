# PR Description: Per-Bot Independent API Provider Isolation for Orca Bots

> **Related Issue**: Partially addresses `stablyai/orca#45257` (Support CodeBuddy and custom API providers for Orca Bots).  
> CodeBuddy Bot support was already merged in `#46889`. This change implements **part** of `#45257`: independent Claude API Provider isolation for Orca Bots. It does **not** claim full resolution of `#45257` (multi-engine custom providers such as Codex / OpenAI-compatible gateways remain future work).

---

## 1. ELI5 & Problem Statement

Today, all Orca Bots share the host's global Claude subscription login (`ClaudeProfileRouter` / `CLAUDE_CONFIG_DIR`) and inherited process environment. Users cannot run normal Claude Code sessions on their subscription while routing specific Bots to dedicated Claude API Keys, custom endpoints, and models without mutating global host configuration (`~/.claude` or shell env) and affecting every other session on the machine.

This change introduces per-Bot independent Provider binding (`execution.authMode: 'host_default' | 'provider'`) with:

- OS-keychain-sealed API key storage (`SecretStore` / Electron `safeStorage`, refusing plaintext fallback)
- Per-run immutable execution snapshots (`BotExecutionContext`)
- Strict child-process environment isolation (stripping conflicting OAuth/subscription/endpoint variables and isolating `CLAUDE_CONFIG_DIR` without touching `process.env` or `~/.claude`)
- Fail-closed resolution (incomplete provider config, missing/revoked credentials, or unmapped remote hosts fail explicitly with zero silent fallback to host subscriptions)
- Worker lineage inheritance, connection testing with cross-origin redirect blocking, distinct upstream error classification, and Bot Settings UI.

---

## 2. Baseline & Supported Scope

- **Baseline Commit SHA**: `89066b3a6a01b6f07f77336de4ce2f222dd5dc29` (`stablyai/orca` `main`, 2026-12-02)
- **P0 Baseline Audit**: [`docs/bot-provider/p0-baseline.md`](./p0-baseline.md)
- **Supported Scope (Phase 1)**:
  - Adapter: `claude` (`protocol: 'anthropic-messages'`)
  - Modes: `host_default` (default for all existing/legacy Bots) and `provider`
  - Model resolution precedence: `bot.execution.modelOverride` → `bot.launch.model` → `provider.defaultModel`
  - Custom `baseUrl` with strict HTTPS enforcement (explicit loopback `localhost` / `127.0.0.1` / `[::1]` HTTP exception; embedded URL credentials & cross-origin redirects rejected)
  - Worker lineage inheritance (Bot Home, Automations, Look around, Tidy-up, retries, resumes, and Bot-spawned Workers / follow-ups)
  - Safe sharing/export (never includes API keys or credential refs; flags `providerBindingRequired: true` so imported bots prompt binding credentials on the execution device)
- **Coexistence with Upstream PR `#48466`**:
  - Uses dedicated `Bot.execution` (`BotExecutionConfig`) without colliding with `#48466`'s `account` / `accountFallback` fields.
  - When `authMode === 'host_default'` (or absent), `claudeStructuredLaunchPart` runs the untouched `prepareClaudeLaunchAccount` / `ClaudeProfileRouter` path so `#48466`'s subscription-account routing continues working seamlessly.

---

## 3. Summary of Changes

### P0 Baseline Audit

- `docs/bot-provider/p0-baseline.md`: File inventory, end-to-end call graph, gap analysis, conceptual model mapping, and coexistence design with `#46889` / `#48466`.

### P1 Real API & Billing Verification + Launch Env Fix

- `src/main/claude/structured/launch/claude-bot-provider-launch.ts`, `claude-structured-launch-bot-provider.test.ts` (`021da699426`): Fixed `envToDelete` ordering bug where `prepareClaudeAccountWithProvider` forwarded injected keys (`ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `CLAUDE_CONFIG_DIR`) into `inheritedEnvToDelete`, causing downstream `buildClaudeChildProcessEnv` and `claudeNamingLaunchInputs` to strip them after overlaying `launch.env`; added TDD regression coverage for both direct Bot and Bot-spawned Worker sessions.
- `docs/bot-provider/p1-billing-check.md`: Real API verification report (native Messages API HTTP `200`, Bot independent provider launch isolation + fail-closed `400 Credit balance is too low`, and Console reconciliation details for A03).

### P2 Core Isolation

- `src/shared/bots/bot-provider-types.ts`: `ProviderConfigSchema`, `BotExecutionConfigSchema`, `BotExecutionContext`, `normalizeBotExecutionConfig`, `validateProviderBaseUrl`, and adapter/protocol compatibility checks.
- `src/shared/bots/bot-provider-errors.ts`: `BotProviderError`, 15 distinct error codes, `classifyProviderHttpFailure` (preserving upstream semantics without collapsing failures to insufficient balance), and `redactProviderSecrets`.
- `src/shared/bots/bot-record-schemas.ts`: Optional backwards-compatible `execution` field on `BotSchema` (`.optional().catch(undefined)`).
- `src/main/bots/bot-provider-credentials.ts`: `BotProviderCredentialStore` backed by Orca's `SecretStore` (OS keychain / `safeStorage`) + `writeSecureFile`, binding every sealed envelope to `(providerId, credentialRef, executionHostId)` and refusing plaintext storage when encryption is unavailable.
- `src/main/bots/bot-provider-store.ts`: `BotProviderStore` storing non-sensitive provider metadata (`~/.orca/bot-providers.json`), invalidating verification on `baseUrl` edits, bumping `configVersion`, and blocking deletion while referenced by Bots (`provider_in_use`).
- `src/main/bots/bot-provider-launch-env.ts`: `applyBotProviderLaunchEnv` (pure env construction, cross-platform Windows case-insensitive stripping of conflicting auth/OAuth/endpoint vars, dedicated `CLAUDE_CONFIG_DIR`).
- `src/main/bots/bot-provider-resolver.ts`: `resolveBotExecutionContext` producing frozen per-run snapshots and failing closed on missing config, missing local credentials, missing remote host credentials (`remote_credential_missing`), or offline hosts (`host_offline`).

### P3 Product Integration

- `src/main/bots/bot-provider-connection-test.ts`: `testBotProviderConnection` using `redirect: 'manual'` (blocking cross-origin credential forwarding), classifying HTTP/protocol/network failures, redacting secrets, and returning an explicit billing disclaimer (connection success does **not** confirm promotional credit billing).
- `src/main/bots/bot-provider-session-binding.ts`: Resolves Bot provider plans for direct Bot sessions and Bot-spawned Worker sessions via `OrchestrationDb` dispatch lineage (`creator_dispatch_id`, `follow_up_of_dispatch_id`, `retry_of_dispatch_id`).
- `src/main/claude/structured/launch/claude-bot-provider-launch.ts`, `claude-structured-launch-types.ts`, `claude-structured-launch-resolution.ts`: Integrates `resolveBotProviderLaunch` into Claude structured launches while leaving non-bot and `host_default` launches completely unchanged.
- `src/main/runtime/agent-session/installation/structured-agent-session-runtime-contract.ts`, `structured-agent-runtime-registrations.ts`, `runtime-structured-agent-session-bootstrap.ts`: Wires `resolveBotProviderLaunch` with `OrchestrationDb` worker lineage lookup into the runtime host.
- `src/main/bots/bot-start-options.ts`: Applies provider model precedence for Bot sessions.
- `src/shared/bots/bot-package.ts`, `src/main/bots/sharing/bot-package-export.ts`, `src/main/bots/bot-package-apply.ts`: Excludes all secrets/provider refs from exports and sets `providerBindingRequired: true` for provider-backed shared bots.
- `src/shared/rpc-contract/bot-provider-params.ts`, `bots-lifecycle-params.ts`, `bots-params.ts`, `rpc-params-catalog.generated.ts`, `src/main/runtime/rpc/methods/bots-providers.ts`, `bot-rpc-methods.ts`, `bots.ts`: Owner-only RPC CRUD, credential rotation/deletion (never echoing plaintext), connection test, and `BotUpdate.execution` handling.
- `src/renderer/src/lib/bot-providers.ts`, `src/renderer/src/components/settings/bots/BotProviderSettingsSection.tsx`, `BotProviderCreateForm.tsx`, `BotProviderSelectedDetails.tsx`, `BotGeneralSettings.tsx`, `src/renderer/src/i18n/locales/en.json`: Bot Settings UI for switching between Host Default and Independent Provider, managing providers & credentials (password input, zero plaintext echo), testing connections, and viewing categorized errors.

---

## 4. Migration, Compatibility & Rollback

- **Legacy Compatibility**: Existing Bot records have no `execution` field and normalize to `{ authMode: 'host_default' }`. Normal Claude Code sessions and legacy Bots exhibit zero behavioral change.
- **Forward/Backward Safety**: `BotSchema.execution` uses `.optional().catch(undefined)` so older/malformed fields never corrupt a Bot record. Switching a Bot's agent clears incompatible `execution` bindings cleanly.
- **Deletion Guard**: Deleting a Provider while referenced by any Bot is refused (`provider_in_use`) with the referencing Bot IDs until unbound.
- **Rollback Plan**: Reverting this PR leaves existing Bots functional on `host_default`. Non-sensitive metadata (`~/.orca/bot-providers.json`) remains inert and ignored; OS-keychain-sealed credentials (`~/.orca/bot-provider-credentials.json`) remain encrypted at rest and are never exported in plaintext.

---

## 5. Verification & Test Results

### Automated Checks Executed

1. **Dedicated Unit & Integration Suites (8 files, 26/26 tests passed)**:
   ```bash
   npx --yes pnpm@12.18.0 test \
     src/shared/bots/bot-provider-types.test.ts \
     src/shared/bots/bot-provider-errors.test.ts \
     src/main/bots/bot-provider-credentials.test.ts \
     src/main/bots/bot-provider-resolver.test.ts \
     src/main/bots/bot-provider-connection-test.test.ts \
     src/main/bots/bot-provider-launch-integration.test.ts \
     src/main/claude/structured/launch/claude-structured-launch-bot-provider.test.ts \
     src/main/runtime/rpc/methods/bots-providers.test.ts \
     --maxWorkers=2
   ```
   - Result: `Test Files 8 passed (8)`, `Tests 26 passed (26)` (zero real paid API calls; uses local mock HTTP servers, mock `SecretStore`, and real `buildClaudeChildProcessEnv` / `claudeNamingLaunchInputs` regression coverage).
2. **Full Repository Gate (`pnpm check:changed`)**:
   ```bash
   npx --yes pnpm@12.18.0 check:changed
   ```
   - Result: **`✓ 42 check(s) passed in 68.1s`** across all 40 changed files — including `changed-code quality` (0 findings), `format`, `oxlint`, `typecheck` (`tsconfig.node`, `tsconfig.tc.web`, `tsconfig.cli`, `tsconfig.tc.bot-evals`), `unit tests` (affected transitive suites), `rpc params catalog`, `localization coverage`, `localization catalogs`, `localization extraction`, `react-compiler-compat-ratchet`, `dead design-system classes`, `import boundaries`, and all main/renderer ratchets.

### Acceptance Matrix Coverage (Section 11)

| ID  | Scenario                                                  | Status                                                                                                                               | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A01 | Legacy Bot & ordinary Claude sessions                     | **Passed (Automated)**                                                                                                               | `bot-provider-types.test.ts`, `bot-provider-resolver.test.ts`, `bot-provider-launch-integration.test.ts`, `claude-structured-launch-bot-provider.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| A02 | Real official Claude API call & request ID                | **Partially Passed (Native API 200 & Bot Launch Isolation Verified; Bot Live Session Hit Upstream 400 `Credit balance is too low`)** | [`docs/bot-provider/p1-billing-check.md`](./p1-billing-check.md) — Route 1 native `POST /v1/messages` succeeded (`200`, `claude-haiku-5-5`, `req_011ChcYAyHA9s4m12yjxLEa7`, `19 in / 4 out`); Route 2 Bot structured launch (`authMode=provider`) proved isolated `CLAUDE_CONFIG_DIR`, `apiKeySource="ANTHROPIC_API_KEY"`, independent `x-api-key` without OAuth header, and fail-closed behavior with zero subscription fallback, hitting upstream `400 invalid_request_error` (`Credit balance is too low`, `req_011ChcYB2uBjixU6wbzb3hqQ` / `req_011ChcYfZjcAk7VG2L25YJBm`); Route 3 (`claude -p`) skipped per stop-on-4xx policy |
| A03 | $200 promotional API credits billing proof                | **待用户在 Console 核对赠金扣减**                                                                                                    | [`docs/bot-provider/p1-billing-check.md`](./p1-billing-check.md) — Time window: `2026-12-02T07:53:54Z`–`08:00:23Z` (local `02:53:54`–`03:00:23 -05:00`). Billable tokens: Route 1 `req_011ChcYAyHA9s4m12yjxLEa7` (`claude-haiku-5-5`, `input_tokens=19`, `output_tokens=4`, total `23` tokens); Route 2 `req_011ChcYB2uBjixU6wbzb3hqQ` and `req_011ChcYfZjcAk7VG2L25YJBm` rejected with HTTP `400` (`Credit balance is too low`, `0` tokens). UI connection test explicitly disclaims billing proof                                                                                                                                  |
| A04 | Multi-Bot concurrent isolation (A/B)                      | **Passed (Automated)**                                                                                                               | `bot-provider-resolver.test.ts`, `bot-provider-connection-test.test.ts`, `claude-structured-launch-bot-provider.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| A05 | Worker / Automation / Retry / Resume inheritance          | **Passed (Automated)**                                                                                                               | `bot-provider-launch-integration.test.ts` (Bot Home, automation, worker, follow-up/retry lineage)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| A06 | Custom endpoint, HTTPS & cross-origin redirect block      | **Passed (Automated)**                                                                                                               | `bot-provider-types.test.ts`, `bot-provider-resolver.test.ts`, `bot-provider-connection-test.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| A07 | Global environment & user config protection               | **Passed (Automated)**                                                                                                               | `bot-provider-resolver.test.ts`, `claude-structured-launch-bot-provider.test.ts` (`process.env` & `~/.claude` untouched; Windows case-insensitive strip tested)                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| A08 | Remote execution host missing/offline/revoked credentials | **Passed (Automated at Schema/Resolver Layer)**                                                                                      | `bot-provider-credentials.test.ts`, `bot-provider-resolver.test.ts` (`remote_credential_missing`, `host_offline`, zero fallback to local key or host subscription)                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| A09 | Credential lifecycle & zero secret leakage                | **Passed (Automated)**                                                                                                               | `bot-provider-credentials.test.ts`, `bot-provider-errors.test.ts`, `bot-provider-connection-test.test.ts`, `bot-provider-launch-integration.test.ts`, `bots-providers.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| A10 | Distinct upstream error classification & retry control    | **Passed (Automated)**                                                                                                               | `bot-provider-errors.test.ts`, `bot-provider-connection-test.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| A11 | Migration, rollback & reference deletion protection       | **Passed (Automated)**                                                                                                               | `bot-provider-types.test.ts`, `bot-provider-resolver.test.ts`, `bots-providers.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| A12 | Full Agent tool/stream/cancel/resume E2E                  | **Not Covered in Automated Unit/Integration (Requires Live Agent Run)**                                                              | Launch wiring verified in `claude-structured-launch-bot-provider.test.ts`; live tool-call/streaming/cancel E2E requires live API session in P1/A02                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

---

## 6. Known Limitations & Follow-Ups

1. **P1 / A02 / A03 Live Billing Verification**: Executed under user-approved $5 budget cap ([`docs/bot-provider/p1-billing-check.md`](./p1-billing-check.md)). Native `POST /v1/messages` succeeded (`200`, `req_011ChcYAyHA9s4m12yjxLEa7`, `19 in / 4 out`), and Bot independent provider launch (`authMode=provider`) proved isolated `CLAUDE_CONFIG_DIR`, `apiKeySource="ANTHROPIC_API_KEY"`, and fail-closed non-fallback behavior, but the same test key received HTTP `400` (`Your credit balance is too low to access the Anthropic API`) on Claude Code's `POST /v1/messages?beta=true` (`req_011ChcYfZjcAk7VG2L25YJBm`). A03 remains **待用户在 Console 核对赠金扣减** for `2026-12-02T07:53:54Z`–`08:00:23Z`.
2. **Remote Execution (`hostId`)**: Current Orca `BotSchema` restricts v1 bots to `hostId: 'local'`. Schema, credential sealing, and resolver explicitly enforce per-host credential isolation (`remote_credential_missing` / `host_offline`) without cross-device secret transport, ready for future SSH/WSL bot hosting.
3. **Additional Engines**: First phase targets `adapter: 'claude'` (`protocol: 'anthropic-messages'`). Extending to Pi, Codex, CodeBuddy, or OpenAI-compatible gateways can build on the same `ProviderConfig` / `BotExecutionConfig` abstractions in follow-up PRs.
4. **UI Screenshots**: Electron CDP rendered UI screenshots were not captured in this headless implementation pass; visual polish and interactive verification in desktop light/dark mode should be run before upstream PR submission.
