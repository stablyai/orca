# Bug evidence: model identity in chat does not follow the model that served the turn

## 1. Reported symptom (owner's live CodeBuddy chat via agent-desk)

> "powered by" / model badge said **Claude Sonnet 5**; system context explicitly stated
> `You are powered by the model named Claude-Sonnet-5-1M, the exact model ID is claude-sonnet-5-1m`.
>
> Session logs for the **same conversation** showed some turns were actually served by Hunyuan:
> `requestModelId=hy4.1-flash`, `requestModelName="Hy4.1 flash"` (`hy4.1-flash` / `Hy4.1 flash`).
>
> "The owner only discovered this by reading raw session logs after the fact; the UI/system-prompt-level model announcement did not match the model that actually generated at least one of the replies in the same chat."

## 2. Where the announcement comes from (search results)

| Search term                           | `stablyai/orca` repo                      | Found in                                                                                                                                                                                                          |
| ------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `powered by the model named`          | **0 matches**                             | CodeBuddy CLI harness `product.json` (`cli-agent-prompt` template): `<codebuddy_background_info>You are powered by the model named {{modelName}}. The exact model ID is {{modelId}}.</codebuddy_background_info>` |
| `codebuddy_background_info`           | **0 matches**                             | same harness template                                                                                                                                                                                             |
| `requestModelId` / `requestModelName` | **0 matches**                             | agent-desk / WorkBuddy bot-hosting session logs (not in this repo)                                                                                                                                                |
| `automatic account switching`         | `docs/site/content/docs/telemetry.mdx:36` | -                                                                                                                                                                                                                 |
| `usage-limit continuation`            | `docs/site/content/docs/telemetry.mdx:35` | -                                                                                                                                                                                                                 |

Orca's own automatic account switching (`src/main/providers/accounts/automatic-account-switch.ts`,
`src/main/native-chat/agent-session-wire/recovery/structured-agent-session-account-switch-controller.ts`)
switches **accounts** on usage limits (`automatic-account-switch.ts` has zero `model` references).
It cannot substitute `claude-sonnet-5-1m` with `hy4.1-flash`. That cross-model substitution is
made by the hosted backend (agent-desk / WorkBuddy) when it dispatches a turn, **outside this repo**.

### Reproduction status

**Full end-to-end reproduction was not possible locally.** This repository contains the desktop/host
client and `cloud/` relay/push services, not the agent-desk model-routing service or CodeBuddy's
"powered by" badge renderer. The root cause of the owner's exact badge is therefore established from
the harness template (`{{modelName}}` / `{{modelId}}` rendered before dispatch), the repo's code and
docs, and the owner's raw-log evidence — not by running the hosted backend.

### Client-side counterpart that IS in this repo

Orca has the same "announce the configured model, not the served model" failure mode after a switch:

- `src/main/native-chat/agent-session-wire/options/structured-agent-session-ran-options.ts:253` gets
  the served model from dispatch proof `executed.model` (falling back to `message.model`).
- `src/main/runtime/agent-session/records/agent-session-record-options.ts:125-143`
  (`recordAgentSessionRanOptions`) refused any executed `model` that differed from `record.options.model`
  (`if (saved.model !== undefined && saved.model !== model) return record`), leaving the stale
  configured model as `options.model` — the value the UI model pill reads
  (`src/renderer/src/components/native-chat/session/options/controls/NativeChatSessionOptionPickers.tsx:190-195`).
- `src/main/native-chat/agent-session-wire/operations/structured-agent-session-target-selection.ts:268-317`
  (`flushPendingModelChange`) then clears `pendingModelChange` while writing `curOpts` (the stale saved
  options), and writes the inline divider from `modelSwitchStatusBody`
  (`src/main/runtime/agent-session/records/agent-session-record-options.ts:205-210`), which announces
  `pendingModelChange.toModel` rather than the model that actually ran.

Result: after a silent switch/routing fallback, the chat UI keeps naming the old configured model
while the turn ran a different one — the same class of mismatch the owner observed.

## 3. Before / after transcript (text stand-in for a screenshot)

No live hosted UI is available to screenshot. The transcript below is produced by calling the real
`recordAgentSessionRanOptions` and `modelSwitchStatusBody` functions with `origin/main` code (BEFORE)
and the patched code (AFTER). Scenario: chat configured/announced on `claude-sonnet-5-1m`
("Claude Sonnet 5"), pending switch recorded, dispatch proof (`executed.model`) reports `hy4.1-flash`.

```text
=== BEFORE ===
no-switch       : options={"effort":"high","model":"claude-sonnet-5-1m"} pending=none
after-switch    : options={"model":"claude-sonnet-5-1m"}
pending target  : claude-sonnet-5-1m
chat divider    : Switched model from Claude Sonnet 5 to Claude Sonnet 5
=== AFTER ===
no-switch       : options={"model":"claude-sonnet-5-1m","effort":"high"} pending=none
after-switch    : options={"model":"hy4.1-flash"}
pending target  : hy4.1-flash
chat divider    : Switched model from Claude Sonnet 5 to Hy4.1 Flash
```

Before: badge/options stay on `claude-sonnet-5-1m` and no honest switch is recorded.
After: `options.model` and the conversation's model-switch divider both follow the served `hy4.1-flash`,
while the normal (no-switch) path is unchanged.

## 4. Minimal diff visualization

```diff
--- a/src/main/runtime/agent-session/records/agent-session-record-options.ts
+++ b/src/main/runtime/agent-session/records/agent-session-record-options.ts
@@ -127,18 +127,32 @@ export function recordAgentSessionRanOptions(
   { model, options, models: _models, ...at }: AgentSessionRanOptions
 ): AgentSessionRecord {
   const saved = record.options ?? {}
-  // These run options cannot follow a concurrent model change.
-  if (saved.model !== undefined && saved.model !== model) {
+  // Dispatch proof for a pending switch outranks saved intent; stale run options cannot.
+  const pending = record.pendingModelChange
+  const servedAfterSwitch =
+    pending && saved.model !== undefined && saved.model !== model ? model : undefined
+  if (saved.model !== undefined && saved.model !== model && !servedAfterSwitch) {
     return record
   }
   const added = Object.entries({ ...options, model }).filter(
-    ([key]) => key !== 'interactionMode' && saved[key] === undefined
+    ([key]) =>
+      key !== 'interactionMode' &&
+      (saved[key] === undefined || (key === 'model' && servedAfterSwitch !== undefined))
   )
   return added.length === 0
     ? record
     : replaceAgentSessionRecordOptions(record, {
         ...at,
-        options: { ...Object.fromEntries(added), ...saved }
+        options: { ...saved, ...Object.fromEntries(added) },
+        ...(servedAfterSwitch !== undefined && pending && pending.toModel !== servedAfterSwitch
+          ? {
+              pendingModelChange: {
+                ...pending,
+                toModel: servedAfterSwitch,
+                toModelLabel: undefined
+              }
+            }
+          : {})
       })
 }
```

## 5. Validation

- `pnpm test src/main/codex/structured/turns/codex-structured-turn-effort.test.ts --maxWorkers=2`: 26 passed
- `pnpm test src/main/acp/session/start/acp-structured-handshake-session-open.test.ts src/main/runtime/rpc/callers/rpc-change-origin.test.ts --maxWorkers=2`: 18 passed
- `pnpm tc:node`: no type errors (26,003 files)
- `oxlint --threads=2` on the touched file: 0 warnings, 0 errors
- `oxfmt --threads=2 --check` on the touched file: clean
- Direct before/after call of the real functions: transcript in section 3
