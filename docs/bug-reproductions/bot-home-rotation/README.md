# Automatic Home Chat rotation

This implements item 1 of [#60580](https://github.com/stablyai/orca/issues/60580), independently of the partial usage report in #61389. It does not implement a budget or model routing.

## Policy contract

The host persists `homeRotation: { setting, since }` on the bot through the existing bot store. Missing or malformed settings are off. The owner’s host connection, including its CLI, can update them through a non-shared RPC; teammate share connections cannot. Generic bot edits keep the existing owner-surface gate; clearing the policy removes it. Enabling requires at least one trigger:

- `dailyAt`: `HH:mm` in the execution host's local timezone, using the existing automation calendar and DST rules.
- `afterTurns`: ended turns (including failed/interrupted turns) in the current Home session, using the journal's maintained turn count.
- `contextTokens`: the provider's latest known main-thread context input, including input cache. Unknown or percentage-only context does not satisfy a token threshold. Output tokens are not added to context input.

CLI edits send only named fields and are merged against the current policy inside the controller write queue, so a checkpoint edit cannot undo a concurrent disable. Triggers are alternatives. A daily occurrence must be newer than both the Home's durable creation time and the saved policy's activation time. Unrelated edits and unchanged settings preserve this activation time; enabling or changing the daily time starts a new schedule. Sleeping through several days owes one replacement, not a replay of every missed day. A manual replacement satisfies old daily slots too. No independent rotation ledger or timer is needed for those decisions.

The optional `saveOpenItems` setting requests a bounded checkpoint of outstanding items before replacement. It is off by default. Existing memory, items, chat history and the existing Home handover remain the source of truth; a checkpoint is not a model-generated summary of the full transcript.

## Settings UI

Desktop Settings → Bots and the bot panel both expose Schedule → Home rotation. The mobile bot settings expose the same page. Owners can edit all triggers, enable/disable rotation and select the bounded open-item checkpoint; shared viewers cannot see or change this policy. Blank fields clear a trigger, and enabling needs at least one valid trigger. Offline and in-flight saves disable controls; failures retain the edits.

Both forms send only edited fields through the existing host-targeted patch RPC. Reverted edits are forgotten, so later remote changes are not overwritten by an unrelated save. Desktop publishes the confirmed policy response before refreshing the list; mobile applies the typed mutation reply. No polling, additional collector or new rotation policy is introduced by the UI. The existing mobile execution-host table admits the setter on the bot’s host. The generic `bots.update` path also rejects policy edits and clearing by shared callers, matching the dedicated setter.

## Runtime safety and cost

The existing automation minute tick checks only enabled bots. A single pass per runtime prevents overlaps. Full wake and shutdown checks gate admission. Home and session locks serialize replacement against bot sends/manual resets; the existing native host close lane requires provable idle state, no queued input and no active chat reader. Busy/unknown work is retried on a later tick, never stopped to meet a schedule. Configuration changes invalidate the attempt, including a compare-and-set inside the bot store queue.

A clear successor is read and closed as the live session while the original Home pointer remains the compare target. Ended-turn thresholds apply to the current journal epoch (a clear starts the count again). Context reads decode at most 128 newest turn markers and return unknown when older facts are outside that window. Daily/turn triggers avoid the context read when already due. No transcript parser, provider query, inference or additional timer is introduced.

Only the owner’s Home rotates. Teammate Homes, side chats and group rooms are unchanged. A selected remote/headless host runs its own scheduler and native Home; no paired client performs a second rotation. Folder workspaces need no Git. The existing replacement preserves history and memory, hands over active runs/waits and handles queued messages using its established rules. Automatic rotation retains the old tab identity as history to protect offline phone drafts; the new Home is shown without focus when the old one was visible. Closing historical tabs remains a user action; a failed tab publication does not stop handover.

A failed checkpoint defers replacement. A proven absent items database produces an empty checkpoint; permission and I/O errors still defer replacement. Its single memory file is replaced atomically, limited to 20 item titles (200 characters each) and total count, with secret-like strings redacted. It is not an AI summary and does not claim to preserve unrecorded conversation details. Normal journal/store opening and the established Home replacement machinery still have their existing persistence cost.

## Restart admission regression

An isolated scheduler run exposed a cold-chat bug in existing automatic-close admission: a persisted released lease without a child was still classified as an unproven replaced runtime. The close lane now recognizes a reconciled released lease with no child as separate evidence, while retaining pending-ingress, queued-input, reader-snapshot, conflict and recovery guards. The real host/store regression reopens from disk and refuses a recovering lease. Reverting only that distinction makes the positive regression fail with the original refusal; the production source was restored before validation.

## End-to-end proof

The built CLI configured a disposable native bot through the real headless server, and the real automation minute tick replaced its persisted Home after the one-turn threshold. The first successful run observed a new Home ID after 60.6 seconds. This is a measured scheduler observation, not an exact-minute guarantee. The same CLI read and disabled the policy afterward. Real bots, credentials and provider transcripts were not touched.

The desktop UI was also exercised through Playwright CDP against a hidden Electron instance with a disposable profile: enable all three criteria and checkpoint, save through the real RPC, reload, verify persisted values, then disable while preserving the triggers. Viewport: 1200 × 900. Desktop form fixtures cover panel widths (280/380 px) and the Settings column (900 px), light and dark. Run `pnpm fixtures:shot 'settings/bots/BotHomeRotationSection:*' --theme both`. The mobile form was rendered through React Native Web at 390 × 844, light/dark, and submitted an explicit field patch using the real typed operation against fixture data; physical phone/paired-device execution was not exercised.

A real dispatcher/runtime/store regression additionally admits the owner-phone scope, refuses shared policy edits and `null` clearing through the generic method, refuses the shared dedicated setter, and preserves owner-desktop versus agent-CLI behavior. Removing either the mobile admission or shared-field guard makes that regression fail; restoring both makes it pass. This exercises caller admission, not a physical phone or remote relay transport.
