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

Desktop Settings → Bots and the bot panel both expose Schedule → Home rotation. The mobile bot settings expose the same page. Owners can edit all triggers, enable/disable rotation and independently select the bounded open-item checkpoint or optional context summary; shared viewers cannot see or change this policy. Blank fields clear a trigger, and enabling needs at least one valid trigger. Offline and in-flight saves disable controls; failures retain the edits.

Both forms send only edited fields through the existing host-targeted patch RPC. Reverted edits are forgotten, so later remote changes are not overwritten by an unrelated save. Desktop publishes the confirmed policy response before refreshing the list; mobile applies the typed mutation reply. No polling, additional collector or new rotation policy is introduced by the UI. The existing mobile execution-host table admits the setter on the bot’s host. The generic `bots.update` path also rejects policy edits and clearing by shared callers, matching the dedicated setter.

## Runtime safety and cost

The existing automation minute tick checks only enabled bots. A single pass per runtime prevents overlaps. Full wake and shutdown checks gate admission. Home and session locks serialize replacement against bot sends/manual resets; the existing native host close lane requires provable idle state, no queued input and no active chat reader. Busy/unknown work is retried on a later tick, never stopped to meet a schedule. Configuration changes invalidate the attempt, including a compare-and-set inside the bot store queue.

A clear successor is read and closed as the live session while the original Home pointer remains the compare target. Ended-turn thresholds apply to the current journal epoch (a clear starts the count again). Context reads decode at most 128 newest turn markers and return unknown when older facts are outside that window. Daily/turn triggers avoid the context read when already due. With context summarization off, no transcript parser, provider query, inference or additional timer is introduced. Summarization adds one explicit background agent turn only when rotation is due and safely idle.

Only the owner’s Home rotates. Teammate Homes, side chats and group rooms are unchanged. A selected remote/headless host runs its own scheduler and native Home; no paired client performs a second rotation. Folder workspaces need no Git. The existing replacement preserves history and memory, hands over active runs/waits and handles queued messages using its established rules. Automatic rotation retains the old tab identity as history to protect offline phone drafts; the new Home is shown without focus when the old one was visible. Closing historical tabs remains a user action; a failed tab publication does not stop handover.

A failed checkpoint defers replacement. A proven absent items database produces an empty checkpoint; permission and I/O errors still defer replacement. Its single memory file is replaced atomically, limited to 20 item titles (200 characters each) and total count, with secret-like strings redacted. It is not an AI summary and does not claim to preserve unrecorded conversation details. Normal journal/store opening and the established Home replacement machinery still have their existing persistence cost.

## Restart admission regression

An isolated scheduler run exposed a cold-chat bug in existing automatic-close admission: a persisted released lease without a child was still classified as an unproven replaced runtime. The close lane now recognizes a reconciled released lease with no child as separate evidence, while retaining pending-ingress, queued-input, reader-snapshot, conflict and recovery guards. The real host/store regression reopens from disk and refuses a recovering lease. Reverting only that distinction makes the positive regression fail with the original refusal; the production source was restored before validation.

## End-to-end proof

The built CLI configured a disposable native bot through the real headless server, and the real automation minute tick replaced its persisted Home after the one-turn threshold. The first successful run observed a new Home ID after 60.6 seconds. This is a measured scheduler observation, not an exact-minute guarantee. The same CLI read and disabled the policy afterward. Real bots, credentials and provider transcripts were not touched.

The desktop UI was also exercised through Playwright CDP against a hidden Electron instance with a disposable profile: enable all three criteria and checkpoint, save through the real RPC, reload, verify persisted values, then disable while preserving the triggers. Viewport: 1200 × 900. Desktop form fixtures cover panel widths (280/380 px) and the Settings column (900 px), light and dark. Run `pnpm fixtures:shot 'settings/bots/BotHomeRotationSection:*' --theme both`. The mobile form was rendered through React Native Web at 390 × 844, light/dark, and submitted an explicit field patch using the real typed operation against fixture data; physical phone/paired-device execution was not exercised.

A real dispatcher/runtime/store regression additionally admits the owner-phone scope, refuses shared policy edits and `null` clearing through the generic method, refuses the shared dedicated setter, and preserves owner-desktop versus agent-CLI behavior. Removing either the mobile admission or shared-field guard makes that regression fail; restoring both makes it pass. This exercises caller admission, not a physical phone or remote relay transport.

## Optional Home context summary

`summarizeContext` defaults to false, including persisted policies from before this field existed. It is independent of `saveOpenItems`. Enable it in the desktop/mobile Home rotation page, or `orca bot home-rotation set --bot <name> --summarize-context yes`. Partial edits never inject this default into another field’s patch.

When due and idle, capture the current live Home’s epoch and sequence using the existing SQLite continuation reader: at most 256 recent scanned rows and 40,000 serialized item bytes. Pending prompt-eligibility indexing or no readable prose defers rotation. Only message prose is forwarded; tools, reasoning and attachment contents are excluded, and outside inputs are labeled. Secret-like strings are redacted. Coverage and truncation are explicit, rather than claiming all open context was preserved. This does not compact the running provider context or delete its history.

Release the Home/session locks before starting the summary. Register its purpose separately from Tidy-up in the existing background-run store and require successful durable persistence before launching. Generalized reply-only classification applies to provider tools/hooks/MCP, Orca RPCs, connector actions and chat/audience filters; ID-only role tombstones survive history trimming, bot deletion and reload. Ordinary scheduled Tidy-up history, counters and policy are not reused for summary runs.

Use the configured bot agent and its existing launch machinery. The host permits one summary execution and one prepared receipt at a time, with a five-minute awake-time run limit and at least 15 minutes between attempts per bot. It revalidates live lineage, cursor, configuration, readers and idle work before delivery; failed, ambiguous, timed-out, slept-through or stale replies do not authorize replacement. Source changes after delivery may still incur tokens before their result is discarded. Preparation does not hold Home locks or await inference in the scheduler tick. Finished receipts expire after 15 minutes and are invalidated by changed configuration or source. Summary completion is consumed on a later existing scheduler tick; this is not an exact-time guarantee.

Validate the reply as bounded JSON (6,000 characters maximum), then publish an immutable `memory/home-context-<run-id>.md` through a fsynced temporary file and exclusive publication. A retry accepts an existing file only if its bytes match, preserving owner edits. The bot memory writer publishes a newest-first reference in MEMORY.md, preserving unrelated facts and recording its change in memory history. Revalidate the source before writing the reference and compare its cursor again synchronously inside the native idle-close lane. If closing or replacement is subsequently refused, the file remains an explicitly dated historical snapshot, not evidence that rotation happened. A failed generation or memory save keeps the old Home.

Previous snapshot files remain for old references, memory-history Undo and inspection; no automatic retention reduction is added. Existing transcripts remain authoritative. The generated summary can omit, misunderstand or misclassify information; its follow-up suggestions are not executable tasks. Neither its content nor the rotation policy authorizes a budget, stop/resume mechanism or model/account rerouting.

### Measured read alternatives

These read-path measurements correspond to commit `8d4fbbeb5e2`; the subsequent role-retention and asynchronous-publication corrections are recorded separately below.

macOS arm64, Node 26.13.0 with built-in SQLite, fresh process for each mode. Synthetic text-only journal: one Home, alternating user/assistant messages, sequences 1..N, no date filter. Representative: 200 messages with 500 repeated text characters each; extreme: 20,000 messages with 2,000 each. These are summary-read measurements, independent of #61389’s usage-report benchmarks. The comparison is the existing full continuation API as an implementation alternative versus the bounded API selected here; the previous summary-disabled feature performed zero additional summary reads or inference.

| Scenario        | Read path                | First read | Warm median, 20 reads | Serialized result | RSS before → after first read and serialization |
| --------------- | ------------------------ | ---------: | --------------------: | ----------------: | ----------------------------------------------: |
| 200 messages    | Full-history alternative |    2.30 ms |               0.82 ms |         130,571 B |                       85,737,472 → 87,375,872 B |
| 200 messages    | Bounded summary          |    3.49 ms |               0.62 ms |          33,092 B |                       85,606,400 → 87,195,648 B |
| 20,000 messages | Full-history alternative |  177.11 ms |             133.10 ms |      43,205,681 B |                      84,000,768 → 307,560,448 B |
| 20,000 messages | Bounded summary          |    3.44 ms |               0.41 ms |          36,886 B |                       85,868,544 → 87,490,560 B |

Full-result serialization took 0.036/18.389 ms; bounded-result serialization took 0.007/0.009 ms. Generated prompt UTF-8 sizes, including instructions and message JSON, were 33,735/37,527 B. RSS is a process observation, not the JSON size, retained heap, a peak measurement or a portable allocation guarantee. “First read” is a fresh process and reader, not a flushed OS filesystem cache. CPU load was not isolated and small journals need not be faster; the contract is bounded decoding, not an absolute timing guarantee. These direct SQL reads do not measure actual worker RPC transfer or remote transport. Production uses the same bounded worker query, and only the selected excerpt is materialized for the summary; history is not transferred to the CLI or phone by this path.

Residual costs: the provider keeps the ordinary background conversation’s prompt/reply in its journal; historical snapshot files and background session IDs remain stored. The existing background-run file is serialized and atomically replaced at registration and completion; role indexes rebuild after state changes, so storage/serialization still grows with retained background sessions. The bot memory writer and Home transition retain their existing persistence costs. No additional work is added to each bot turn. An unavailable provider, an edited snapshot, continuous new Home activity or repeated failures can postpone rotation indefinitely; no failure silently falls back to dropping the summary.

### Validation of the summary path

The built CLI and actual isolated headless server executed the normal automation scheduler with a scripted Claude SDK child, using the real provider transport, turn watcher, journal, memory writer and Home replacement. The child echoed the user-message identity, returned one fixed structured summary and ran with `--tools=`. One summary run produced a 510-byte snapshot, referenced from MEMORY.md, and the next tick rotated Home in 122.9 seconds; the historical tab remained and the fresh Home itself stayed at rest. The prompt content JSON was 1,379 bytes in this small fixture. This is one simulated provider turn, not a paid model-quality evaluation or a claim that rotation with summary performs no inference. Early fixture attempts omitted the provider’s user echo and were correctly rejected as an unattributed result, leaving Home unchanged.

Real persistence/parser/state invariants cover legacy defaults versus partial patches; role registration write failure, trim/delete/reload and RPC refusal; bounded SQLite selection and unavailable/stale snapshots; memory publication without overwriting owner edits, deleting similarly prefixed owner notes or publishing a stale reference; and idle-close cursor refusal even when newer work has already settled. Desktop fixtures include the summary option in light/dark; mobile uses the existing form/typed mutation path. Physical phone, paired relay, Windows/Linux and paid-provider inference have not been exercised locally.

The new summary switch was saved through the actual desktop UI → RPC → bot store in a hidden Electron renderer at 1200 × 900, then verified after reload and disabled while preserving the saved triggers. Four guard regressions were also demonstrated by temporarily reverting role tombstones, exclusive snapshot publication, source-cursor checks and final close-cursor evidence: all four targeted files failed. Production bytes were restored before the final gate.

### Background-session retention follow-up

An isolated file-store measurement with 1,000 bots created/deleted without background sessions found 78,900 persisted JSON bytes and 1,000 unnecessary empty records in the initial tombstone implementation. Empty records are now removed: the same workload writes 11 JSON bytes and retains zero bot records. These are persisted/serialized file bytes, not RSS or RPC measurements. Deleted bots with known background sessions still retain their ID-only role tombstones, as the real persistence regression verifies after reload.

CodeRabbit identified that quiet-close eligibility classified summaries as Tidy-up runs and consulted the wrong history. An indexed summary-role lookup now selects `homeSummary.runs`; Tidy-up retains its own history. A disk-backed store regression fails with the original implementation and passes after the correction: the latest finished summary stays protected even after a Tidy-up completes, older summaries remain eligible for quiet closure, and Tidy-up protection remains intact. The focused close/persistence checks exercise the existing guard used both at selection and the final close recheck.

Snapshot publication now uses the asynchronous hardlink counterpart of the existing exclusive-publication helper, including asynchronous Windows ACL repair. The real file/memory invariant still rejects overwriting an owner-edited snapshot. This removes synchronous filesystem work from the scheduled publication path without adding a blocking-call exception.
