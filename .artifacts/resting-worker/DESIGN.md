# Resting workers, then stop agents held by stuck Dispatches and finished bot runs: design D3.1

D3.1 amends D3 (head a7580d32, sha256 28402932…0701) for the chair's PASS WITH CONDITIONS (msg_08edab91b4d7):
K1-K3, K5 and K6 gate PR 1; K4 gates PR 2; K7 and K8 gate PR 3. §11 maps each condition to the amended text and tests.

Eng - Perf item 3415. This is a private design record, not PR text.

- **Base:** stablyai/orca `origin/main` 6b1feccfbbee.
- **Guides:** devex `bots/engineering.md` and `bots/company_guide.md` (2026-12-05).
- **Earlier rounds** (Team Eng Reviewer, the M4 chair, item 1392; Fable 5.2 high plus Sol 6.1 medium):

  | Round | File           | sha256    | Head     | Verdict                       |
  | ----- | -------------- | --------- | -------- | ----------------------------- |
  | D1    | `DESIGN-D1.md` | 3cc6333c… | 29f6455d | REVISE, B1-B6                 |
  | D2    | `DESIGN-D2.md` | f6c16ed2… | 1b01dd5f | REVISE, R1-R4 plus should-fix |

  The UX verdict is in `UX-D1.md`.

- **This revision** closes R1-R4 and answers each should-fix. §10 maps every finding.
- **No runs:** nothing was built or run. The host load was above 100, so everything here comes from reading the
  source.

**The biggest change since D2 (R1).** `observeStructuredSession` stays exactly main's process verdict. "Resting" is a
first-class _worker_ state, computed as an overlay in the worker-level readers that already hold custody. The brief
asked for `observeStructuredSession` itself to show "resting". The council found that the process verdict is exit
proof for close, release, teardown and stop. It also found that the function has no database or worker identity to
judge custody with. This revision follows the council, and records the change for Eng - Perf.

## 1. Root cause (unchanged)

**R1 (the defect, not the finding).** A deliberate rest releases the lease with death evidence, and every surface
reads that as "exited, recover". This happens on main today for outgrown-retired workers (#57205).

**R2.** Any open Dispatch holds the agent, and the sweep touches the quiet clock every tick, so a stuck Dispatch is
never stopped (`structured-worker-custody.ts:128-144`, `idle-sweep.ts:197-201`).

**R3.** A viewed, finished background bot run keeps its agent for the full window.

## 2. Design

### 2.1 Contract (PR 1)

**(a) The marker and its validity rule (B1, R3).**

- New optional record field
  `restedAt?: { at: number; ownerFence: number; releasedFence: number }`. It is passthrough, like `sleptAt`
  (`agent-session-record.ts:155-156`). The reader accepts it only if all three members are non-negative safe
  integers.
- **Written** only in the `release-surface` transition that releases a rested owner. The command gains
  `rested?: true`. The values are `ownerFence = released owner's fence` and
  `releasedFence = the new lease fence the transition sets`.
- **Never cleared.** Validity is read, not stored. `restValid(record)` requires all of:
  - `lease.claimStatus === 'released'`;
  - `lease.runtimeFence === restedAt.releasedFence`;
  - `lease.deathEvidence !== null`;
  - `lease.deathEvidence.ownerFence === restedAt.ownerFence`.
- **Why fence-bound validity is conservative (R3):**
  - Every reservation moves the fence: `runtimeFence: decision.nextFence`
    (`agent-session-lease-transitions.ts:79-94`; `agent-session-reservation-admission.ts:271`).
  - Every adjudication or recovery that touches the lease rewrites the fence or the evidence.
  - So any later owner, whether woken, failed, crashed, recovered, or run by a build that doesn't know this field,
    makes the marker stale. The worker then reads exactly as on main.
- **The downgrade path:** new rests at owner f → an old build resumes at a higher fence and keeps the unknown field
  (`agent-session-record-stored-form.ts:54-89`) → that owner dies → the new build reads it. The fence differs, so the
  marker is invalid and the worker reads main's verdict. Test C14 covers this.
- **Upgrade:** a worker rested before the upgrade has no marker, and still reads `exited`, as today.
- **Effect on D1's B1 concern.** A failed wake, or a crash during a wake, now reads as main does. That is the
  failure's visible reading: "Stopped unexpectedly" / recover, or "Status unavailable". It is no longer a silent
  "Sleeping" (should-fix N-4).
- **Scope:** the marker is the record plus one transition. No lease shape or epoch field is needed, so there is no
  Path 1 split.

**(b) Eligibility, decided at child end (B4 closed; narrowed in D3.1 for F-5).**

- Six production stops pass `resting: true` on main:
  - the idle sweep (`structured-agent-session-conversation-lifetime.ts:198`);
  - outgrown retirement (`structured-agent-session-host-delivery.ts:133`);
  - Stop all's unlisted work (`structured-agent-session-host-mutations.ts:168`);
  - the two provider-switch stops (`structured-agent-session-provider-switch.ts:244`, `-provider-switch-commit.ts:237`);
  - rewind (`structured-agent-session-rewind.ts:302`).

  `resting` keeps main's meaning at all six.

- A new optional stop-ending field `restMark: 'inactivity'` is passed only by:
  - the idle sweep's `stopAgent`, which carries the ordinary stop and the PR 2 and PR 3 cuts;
  - outgrown retirement, which retires only an agent that owes no work after its turn ended. That is inactivity in
    the user's terms.

  Stop all, provider switch and rewind do not pass it. They never write the marker and read as main. So the tooltip
  "Paused after inactivity" is true of every marked rest. `stopAgent` copies the field to `child.close.restMark`.

- In `endExitedStructuredAgentSessionChildUnderSerialize`:

  `rested = expected && !failedClose && !close?.failure && !exit.failure && close?.cause === 'evict'
  && close.resting === true && close.restMark === 'inactivity' && !exitedDuringStartup`

- The sink-failure rewrite (`structured-agent-session-event-recovery.ts:119-140`) drops `resting` and `restMark`.
- The decision is carried in `lastEndedChild.rested` for retry releases. Paths with no `lastEndedChild` never write
  the marker.

**(c) The process axis is unchanged; the worker overlay is new (R1, B2).**

- `observeStructuredSession`, `observeStructuredWorker`, `structuredSessionCloseSettled`, `chatWorkerRunLiveness`
  and `inspectTerminalProcessIncarnationLiveness` are **byte-identical to main**.
- **`restValid` reads the conversation view the overlay sites already hold, not a raw lease (K3).** The view is
  `agentSessionConversationView`, `agent-session-conversation-view.ts:27-56`:

  `restValid(view) = wellFormed(view.restedAt) && view.ownerObservation.claimStatus === 'released'
  && view.currentFence === view.restedAt.releasedFence
  && view.ownerObservation.deathEvidence?.ownerFence === view.restedAt.ownerFence`

  The view spreads every non-lease record field, so `restedAt` is on it. Readers of raw records (the store writer's
  test and the restored-mail redrive) use `restValidRecord(record) = restValid(agentSessionConversationView(record))`,
  so there is one rule.

- **New pure helper**, in the worker-level module:

  `structuredWorkerAsleep(view, processStatus, held) = processStatus === 'exited' && restValid(view) && held === true`

  Every site evaluates it in this order:
  1. the process verdict (main's);
  2. `restValid` (in memory);
  3. the custody read, last.

  A missing database, a missing custody row or unreadable ownership is not asleep. `held` requires the row to exist:
  `structuredWorkerAddressable` alone answers `owned` when there is no row.

  - The overlay is applied only on a _proven_ exit. `unverifiable`, which includes null evidence, reservations and
    recovering leases, never becomes asleep (R1).
  - `held` is the custody verdict the caller already computed through `structuredWorkerAddressable`
    (`structured-worker-custody.ts:103-122`) or `holdStructuredWorker`. That is the same predicate as mail routing.
    An unreadable tab index or ownership gives `null`, which is not asleep.

Consumer audit. A grep test (C13) pins the _known direct_ callers of the process functions and every overlay site.
It is a tripwire for new callers, not a proof of completeness.

| #   | Caller                                                                                                                                                                                                                      | Axis                                  | After                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `structuredSessionCloseSettled` (`structured-worker-authority.ts:239`)                                                                                                                                                      | process                               | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 2   | `closeStructuredAgentSessionChild` (`structured-agent-session-close.ts:95,111,117,144`)                                                                                                                                     | process                               | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 3   | Worktree teardown (`structured-session-worktree-teardown.ts:101,184-185`)                                                                                                                                                   | process                               | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 4   | `inspectTerminalProcessIncarnationLiveness` (`terminal-resize-listeners.ts:79`) → `worker-release-proven-exit.ts:39`, `stopped-worker-terminal-release.ts:117`                                                              | process                               | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 5   | `closedChatWorkersForSession` (`chat-assignee.ts:105,119`)                                                                                                                                                                  | process                               | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 6   | `chatWorkerRunLiveness` (`chat-worker-runtime-events.ts:38`)                                                                                                                                                                | process, lease                        | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 7   | `single-worker-stop.ts:168`                                                                                                                                                                                                 | process plus addressable              | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 8   | Release completion (`worker-release-completion.ts:108,215-224,247,281`)                                                                                                                                                     | custody, orthogonal                   | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 9   | `inspectSessionWorker` (`session-worker-observation.ts:57-60`), which holds `hold`                                                                                                                                          | overlay site                          | `status` unchanged (process); adds `agentAsleep: true` when the overlay holds                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 10  | `inspectWorkerTerminal` (`worker-observation.ts:45`) and `exposeObservation` (`:141-150`)                                                                                                                                   | carries row 9                         | adds `agentAsleep`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 11  | worker-control show/read (`worker-control.ts:77,258,305`)                                                                                                                                                                   | worker, CLI JSON                      | `liveness` and `status.liveness` stay main's. They are the output source's and the process verdicts, deliberately two (`:126-128`). `agentAsleep: true` is added _beside_ them when row 10 has it. The releasing recheck at `:235` is a process read and is unchanged                                                                                                                                                                                                                                                               |
| 12  | `structured-worker-terminal-read.ts:60`, which holds `hold`                                                                                                                                                                 | process (terminal state) plus overlay | the terminal state stays main's (`exited`), so a caller polling until the source ends still stops. The read result adds `agentAsleep` beside it, in agreement with row 11 (C15)                                                                                                                                                                                                                                                                                                                                                     |
| 13  | `createSessionWorkerLivenessReader` (`session-worker-liveness.ts:137-180`)                                                                                                                                                  | overlay site                          | In the `observed.status === 'exited'` branch, _before_ the `includeResumeGuidance`/`canResume` branch: when `running.kind === 'here'` and `restValid(running.record)` holds, read `db.getWorkerTerminalResourceByHandle(handle)` last. If the row exists and `structuredWorkerAddressable(db, running, row) === true`, return `{status:'asleep', activity}`, where activity comes from the same status row `live()` uses. Otherwise fall through to main's code, unchanged. The reader takes `db` today (`:150`); no new dependency |
| 14  | Its users: Fleet (`worker-list-projection.ts:140`, `worker-observation.ts:229`), Crew (`crew-party-snapshot.ts:61`, `runtime-agent-orchestration-projection.ts:116,200`), Dock (`worker-dock-activity.ts:159`)              | worker                                | via row 13 and §2.1(d)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 15  | `withStructuredLiveness` (`session-workers-method.ts:228-250`; callers `:153`, `connector-worker-activity.ts:91`)                                                                                                           | worker                                | re-projects through `projectOrchestrationFleetWorker`, not a liveness patch (D2-SOL-6)                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 16  | `observeChatAssignee` callers (`session-worker-liveness.ts:136`, `chat-assignee-admission.ts:50`, `chat-task-delivery.ts:46`, `worker-follow-up-choice.ts:92`)                                                              | chat reach                            | unchanged (a reachable chat is already `live`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 17  | `runtime-reference-agents.ts:102`                                                                                                                                                                                           | worker                                | `live` when asleep (it holds the record). Custody goes through the session's structured worker identity (`structuredSessionWorkerAsleep`), not `structuredSessionMailReach`. This is intentionally stricter: a plain chat with a valid marker is never asleep. It costs one identity resolve per exited, reachable, valid-rest record per index build (PR 1 C4)                                                                                                                                                                     |
| 18  | Remote producer `observeRemoteAttachmentLiveness` (`legacy-remote/federation-attachment-observation.ts:89-125`), forwarded by `federationFleetSnapshot` (`federation-control.ts:33-65`) and remote worker-show (`:115-135`) | wire                                  | **unchanged.** It reads the PTY attachment (`showTerminal`, `isRemoteAttachmentProcessCurrent`, `checkTerminalAgentPresence`); its only structured call (`inspectTerminalProcessIncarnationLiveness`) proves absence after a reboot and stays a process read. No remote structured rest produces a new reading                                                                                                                                                                                                                      |
| 19  | Home readers `applyFederatedFleetObservations` (`federated-fleet-snapshot.ts:253-261`), `federated-worker-show.ts:45-55`                                                                                                    | wire                                  | unchanged. A federated `agentAsleep` is out of scope (Path 1 follow-up, if remote structured workers ever rest)                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 20  | `openWorkerTerminal` (`worker-follow-up-choice.ts:153-183`) → `inspectTerminalProcessIncarnationLiveness` (`:167-170`)                                                                                                      | process                               | unchanged. It is reached only for terminal workers: structured workers return at `:97-117`, and an asleep worker with an open tab gets `follow_up` there (W2). C13 pins it                                                                                                                                                                                                                                                                                                                                                          |

**(d) Projection and derived fields (S7, D2-SOL-6).**

- `FleetSessionObservation` adds `{status:'asleep'; activity?}`, which `projectLiveness` switches on exhaustively.
- `projectOrchestrationFleetWorker` is the single place that applies the rules below. Row 15 re-projects through it.
  The rules:
  - **Liveness:** `{verdict:'live', source:'execution_host', observedAt, agentAsleep:true}`.
  - **Stage activity:** the row's state, except that `working` becomes `unknown`.
  - **Waits:** `modelWait` and `backgroundWait` are omitted.
  - **Evidence:** `evidence.liveStatus` is `'unavailable'`, and `lastObservedAt` is the row's time.
  - **Next action:** `none` when ready with no pending input or approval.
  - **Attention:** not interrupted.
- **Activity selector (K5).** `sessionActivityEvidence` (`orchestration-fleet-worker-projection.ts:123-127`) returns
  the activity for `live` _and_ `asleep`, with the same `restoredUnconfirmed` exclusion. It runs before the stage,
  provider, evidence time and waits are derived, so the asleep rules above apply to its output. C1 and C6 assert the
  final normalized objects.
- **Worker tray:** `state` stays `working`. The new optional `OrchestrationSessionWorker.agentAsleep` is absent from
  older hosts.
- **Dock:** the state is the one the row gives, or `idle` with no row. The new optional `WorkerDockEntry.agentAsleep`
  is dropped by older clients' strip-unknown schema.
- **Naming (should-fix):** the field is `agentAsleep`, not `atRest`, because `atRest` is already a create option
  (`bot-chat-session.ts:287`). Internal names are `rested`/`restedAt`. Users see "Sleeping".

**(e) Visible copy (UX-D1, decided; unchanged).**

- An inline muted suffix: "Waiting on coordinator · Sleeping". With no prior label, "Sleeping".
- At narrow widths, the prior label is truncated first.
- Tooltip: "Paused after inactivity. Wakes when messaged or given a task."
- New copy is 2 i18n keys. It needs Jinjing's go-ahead before PR 1 merges.

**(f) Wake.**

- In-process wake is main's path: mail push → `sendAgentTurn` → cold attach on the same handle chain; a follow-up on
  an open tab is delivered in place.
- **During WAKING** (lease reserved), surfaces show main's start reading, `unverifiable` "still starting". This is
  the same brief "Status unavailable" any worker start shows today.

**(g) Restored mail across a restart (B6, R2).** Restored mail reaches an agent only through `RestoredMailRedrive`.
Three sites change, all through one predicate:

`restedWakeEligible(mailboxHandle, sessionId)` (K1, F-6). It takes the mailbox handle, so it can compute its own
custody term. It holds when all of these do:

- **Worker mailbox only.** `mailboxHandle` is `dispatch:<id>` or a structured worker handle
  (`isStructuredWorkerHandle`).

  A Run mailbox (`run:`) or a session address is never eligible. The marker is written for every chat stopped for
  inactivity (`conversation-lifetime.ts:198`), but recovery still starts no coordinator, no bot Home chat and no
  person's own chat. Main's rule that recovery starts no agent holds for them unchanged.

- **Worker custody.** `structuredWorkerMailboxCustody(mailboxHandle, db)` names this `sessionId`. It resolves a worker
  handle, and a `dispatch:` mailbox only when its open Dispatch's assignee is a structured worker, through
  `workerMailCustody`. A Dispatch handed to a chat (a bot Home chat or a person's chat), a Run and a session address
  are never worker custody. (D3.1 named `structuredMailboxCustody`, which routes a chat-assigned Dispatch to the chat:
  C1-1.)

  All three sites read this worker-only custody at their own instant; the classifier does not reuse its
  `resolveTarget` result, which may name a chat.

- The host is installed and not shutting down.
- The record is on this host's store.
- `observeStructuredSession(sessionId).status === 'exited'`.
- `restValidRecord(record)`.

1. **Classifier** (`restored-mail-redrive.ts:288-309`). Before the `released → 'none'` branch, an eligible session
   returns a new `'rested'`.

   The tick (`:257-267`) launches `'running'` and `'rested'` alike. `'rested'` means "eligible to deliver"; it does
   not prove a running process.

2. **Final guard** (`structured-mailbox-pointer-host.ts:277-285`). `beforeRun` admits when the agent is running
   _or_ `restedWakeEligible` still holds at that instant. It is re-checked there.
3. **Escalation retry choice** (`structured-mail-card-admission.ts:70-73`). `retryRefusal` treats an eligible
   session as not needing a running agent.

Bounds:

- **Rate:** launches use the redrive's existing batching, at most 8 per 500 ms tick.
- **Total:** bounded by the held rested _workers_ (worker mailboxes only) that hold unread restored mail.
- **Cold starts** are not otherwise rate-limited, as for any mail wake today. This is stated, not changed.
- **A failed wake is deliberately not retried by restored mail.** Its fence moved, so it is not eligible. The next
  ordinary mail retries it.

Test W4 enters through the real database access, redrive and coordinator chain, and asserts exactly one attempt per
eligible session. It also asserts zero attempts for marked non-worker chats: a coordinator's `run:` mailbox, a session
address, and a Dispatch handed to the chat (a bot Home chat or a person's chat).

### 2.2 Stuck-Dispatch rest (PR 2)

**(1) Hold split** (unchanged from D2). The sweep alone splits `owesWork`:

- Kind-1 holds hold and touch, as main does:
  - queued or delivering work;
  - an active turn;
  - `childWorkOpen`;
  - `providerHoldsDispatch`;
  - an actionable prompt.
- An open Dispatch holds _without touching_ while `now − lastActivityAt < dispatchHoldMs`.
- Other users of `hasOpenDispatch`, and all `release()` paths, are unchanged.

**(2) Eligibility in a form the sweep can see (should-fix).**

- The `hasOpenDispatch` dep for the sweep becomes
  `openDispatchHold(record): 'none' | 'holds' | 'lapsable'`, computed in the runtime bootstrap
  (`runtime-structured-agent-session-bootstrap.ts:231`), next to `structuredWorkerOwesWork`.
- **`'lapsable'`** only when every open Dispatch row on the incarnation meets all of:
  - local: no remote dispatch attachment or federation row;
  - worker state not `starting`, `stopping` or `stop_unknown`;
  - `start_unknown` allowed only once W3 passes.

  And the record meets all of:
  - provider `codex` or `claude`;
  - non-empty `providerHandleChain`.

- Otherwise **`'holds'`**, which is main's behavior.
- **In-agent timers.** A timer the provider does not publish as child work is invisible to the host. After the hold
  it is cut, and the next mail wakes the agent. This is a documented limit (test S7). Codex and Claude background work
  published as child work holds.

**(3) Hold length and timing (N2, D2-SOL-7).**

- `dispatchHoldMs = 2 × idle window`: 60 min at the default 30, uncapped (48 h at the 1440 setting, by the user's
  own choice), and Never is never.
- The sweep ticks every 5 min (`STRUCTURED_AGENT_SESSION_IDLE_SWEEP_INTERVAL_MS`), so the stop lands 0-5 min after
  the hold lapses.
- `lastActivityAt` restarts at reopen (`structured-agent-session-conversations.ts:163`). The worst case is therefore
  per restart: each Orca restart grants one more hold.

**(4) Guarded cut, with the three open parts now specified (B3 closed; should-fix).**

- **Snapshot point (K4).** The snapshot is taken at the entry of `tickUnderSerialize`, in the _second_ serialized
  section after `confirmIdle` returns (`idle-sweep.ts:160-172`). It is taken before that section's first awaited read:
  `owesWork` at `:197`, with its journal and child-work reads at `:229-254`. Facts from the first section are stale
  across the unserialized `confirmIdle` await. The snapshot holds:
  - the cursor;
  - the physical cursor;
  - `operationalRevision`;
  - `admittedSendCount`.
- **Call.** `stopAgent(id, {cause:'evict', resting:true, onlyIf})` is the lifetime's existing guarded route
  (`host-lifetime.ts:78-101`). `onlyIf` checks, synchronously:
  - the same session and child;
  - `!child.close`;
  - unchanged snapshot values;
  - `!deliveryActive`;
  - `!childWorkOpen`;
  - `!providerHoldsDispatch`;
  - the selected policy's window still elapsed under the live setting (§2.2(5); Never vetoes).
  - the Dispatch hold read now (`openDispatchHold`, a synchronous read) still selects the same policy: `lapsable` stays
    `lapsable`, and `none` stays `none`. A worker moving to `stopping` or a new Dispatch since the read keeps the agent
    (PR 2 C1-1).

  The lifetime's own `hasPendingIngress` check precedes it.

- **Result.** A closure flag records whether `onlyIf` admitted the cut.
  - **`'stopped'`**: admitted, and `session.child !== child` after the call. Then `closeConversation` runs.
  - **`'kept'`**: not admitted. The sweep touches and returns, with no `closeConversation`.
  - **Unproven exit:** it throws (main), leaves `child.close` set and skips `closeConversation`. The next tick takes
    main's closing-child route.
  - **A child already closing** (`child.close` set) is stopped through main's _unguarded_ `stopAgent`, which rejoins
    the close. The guarded route returns silently when closing (`host-lifetime.ts:80-82`), and that must not be read
    as `kept`. The next tick rejoins any close still pending (S6).
- This applies to every periodic stop of a running child. `release()` is unchanged.

**(5) Policy selection (K7).** One policy is selected per tick for a running child, from the first matching row below.
Both the precheck (`idle-sweep.ts:203-223`) and `onlyIf` evaluate only the selected policy. A marked run's guard does
not also require the ordinary window.

| #   | Policy            | Applies when                      | Quiet origin     | Window                                     | On `kept` |
| --- | ----------------- | --------------------------------- | ---------------- | ------------------------------------------ | --------- |
| 1   | Never             | idle setting is Never             | —                | no periodic stop of a running child (main) | —         |
| 2   | Work hold         | any kind-1 hold (§2.2(1))         | —                | touch and return (main)                    | —         |
| 3   | Marked bot run    | `child.runAgent` current (§2.3)   | `quietSince`     | `min(idle window, 2 min)`                  | no touch  |
| 4   | Held Dispatch     | `openDispatchHold === 'holds'`    | —                | touch and return (main)                    | —         |
| 5   | Lapsable Dispatch | `openDispatchHold === 'lapsable'` | `lastActivityAt` | `dispatchHoldMs`                           | touch     |
| 6   | Ordinary          | otherwise                         | `lastActivityAt` | idle window                                | touch     |

Notes:

- **Precheck.** A precheck whose window has not elapsed returns without touching, as on main.
- **Refusals.** `onlyIf` refuses only on a real change: ingress, a revision, an admission or child work. The marked
  policy does not touch on `kept`. A real change either moves `lastActivityAt` itself or drops the mark (count ≥ 1),
  so repeated refusals cannot push a quiet origin forward on their own.

### 2.3 Finished bot run rest (PR 3) (R4, B5)

**Founding path, as it is.**

- `startBotSession` (`bot-chat-session.ts:244-296`) creates the chat _at rest_ (`atRest: true`) with a
  `firstMessage`.
- The founding receipt has no submission session, so `admittedSendCount` does **not** count the opening
  (`agent-session-founding-store.ts:23-33`; `agent-session-store-transactions.ts:174,230-232`). The counter is
  in-memory and per host instance.
- The agent starts later, from `wakeDelivery`, which hands over the founded submission.

**Token.**

- **The host stays off the wire (F-7).** The two create functions and their RPC results are unchanged. New main-only
  variants, `createBackgroundStructuredAgentSessionWithHost` and the worktree equivalent, wrap the same code. They
  return `{ created, host }`, where `host` is the instance `ensureHost` returned inside the create, not re-read from
  the registry. Only the receipt helper below calls them, and the RPC handlers keep calling the existing functions. A
  type test asserts that no RPC create result type has a `host` member.
- **`startBotSession` keeps `Promise<string>` (K8).** It stays that way for its other production callers:
  `bot-conversations.ts:69`, `bot-group-membership.ts:302`, `bots-take-over.ts:48-69`, `bot-chat-session.ts:313`
  and `team-share/bot-share-session-start.ts:52-77`.

  A new helper `startBotSessionReceipt` returns `{ sessionId, runAgent? }`. `startBotSession` becomes
  `startBotSessionReceipt(...).then((r) => r.sessionId)`. Only `runtimeBotAutomationSessions.startSession`
  (`bot-automation-sessions.ts:132-143`) calls the receipt helper. `startConversation`'s in-process result gains an
  optional `runAgent`.

- `runAgent = { sessionId, host, opening: clientMessageId }` is set only when `created.ok` and a first message was
  founded.
- **Baseline: 0, by construction.** The founding admits nothing. Any later admission, whether client, mail, drain of
  another queued message or compact, makes the count ≥ 1. A host restart gives a new instance, and the token refuses
  it.
- The token is not minted when the create refused, or when the session already existed without the founding.

**Release.** The signature is `release(sessionId, runAgent?)`, and the call is unchanged without a token.

| Caller                                                                                    | How it gets the token                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dispatcher take+new (`automations/bot-automation-launch.ts:247-252`)                      | The `.finally` already holds `send` in scope and passes `send.runAgent`. The start resolved before `.next(send)`, so there is no late case                                                                                                                                                                                       |
| Look around (`bot-look-around-runner.ts:223-237,265-309`)                                 | `run()` creates a per-run `RunAgentSlot` and passes it to `runRegistered`, which owns the `start` closure. That closure calls `slot.offer(send.runAgent)` after `startConversation` resolves. `run()`'s `finally` calls `slot.seal()`, then passes the sealed token to `release` and to a wrapped closure for `unsettled.finish` |
| Tidy up (`bot-memory-tidy-up-runner.ts:157,312-328`; `bot-memory-tidy-up-reply.ts:20-47`) | `run()` creates the slot and passes it to `startTidyUpTurn`, whose `start` closure offers. The `finally` seals. The deferred branch (`:316-318`) releases without a token                                                                                                                                                        |
| Deferred prune (`bot-unsettled-sessions.ts:14,30`)                                        | Stores the wrapped closure                                                                                                                                                                                                                                                                                                       |

**`RunAgentSlot` (K8).** A local object per run: `offer(token)` and `seal(): token | undefined`.

- `seal()` returns the token only if it was offered before the seal. After the seal, `offer` is a no-op.
- **Late results.** A start that resolves after the run finalized (the limit passed, or the run was deferred) offers
  into a sealed slot and is ignored. No token, so no mark: late results are excluded from early rest. Main's
  late-start cleanup is unchanged (`bot-background-run.ts:184-205` stops the late turn, and the release already
  issued stands). That is the "keep main's late-start cleanup" option.
- **Bounded.** The slot is reachable only from the run's closures and is collected with them. No module map exists.

**Steps, in order:**

1. `await getStructuredAgentSessionHost()?.releaseIdleSession(sessionId)`, with main's `.catch`. This is exactly
   main's call on the registry host, token or not (F-9).
2. If there is a token and `getStructuredAgentSessionHost() === runAgent.host`, `runAgent.host.restRunAgent(runAgent)`.
   Otherwise nothing: a replaced host is a new instance, and the token refuses it.

**Mark (`restRunAgent`, serialized).** It does nothing unless all of these hold:

- **Host and chat:**
  - the host is not disposed;
  - `getStructuredAgentSessionHost() === runAgent.host`;
  - the session is open on it.
- **Agent:**
  - `session.child` exists;
  - it is not `starting` and not closing;
  - the record provider is `codex`;
  - `admittedSendCount(sessionId) === 0`.
- **Proof, in fields that exist** (`AgentJournalSubmission`, `agent-session-journal-types.ts:367-420`):
  - `submission(opening).fence === child.fence` (a fence names exactly one spawn, `host-lifetime` fence reservation);
  - `dispatchState` is `accepted`, or `pending` with `handedOverAt` set;
  - not `rejected` or `unknown`.
- **Re-check after the read:** the same session object, child and count.
- **Duplicate release (D2-SOL-4):** if `child.runAgent` is already set, it is left untouched and the quiet origin is
  not rewritten.

Then it sets `child.runAgent = { markedAt: now }`.

**Lifetime.** The mark lives on the child object and dies with it. The token lives in the run's scope. No module map
exists.

**Quiet, window and cut** (as D2 §2.3, restated):

- **`quietSince`:** null, and the mark is dropped, unless all of these hold:
  - the mark is on the current child;
  - the child is not closing;
  - the count is still 0;
  - the window is not Never.

  Otherwise `quietSince = max(markedAt, lastActivityAt, latest childWork settledAt)`.

- **Window:** policy 3 of §2.2(5), in the periodic tick only: `min(idle window, 2 min)` from `quietSince`. The
  precheck and the guard use it, and the ordinary 30-minute window is not also required (K7).
- **Cut:** the guarded cut of §2.2(4), plus `onlyIf` requiring the mark is current, the quiet still elapsed, and
  `!heldSends().size`.
- **Timing:** on the 5-min tick, a quiet viewed run typically stops 2-7 min after its last activity. This is not
  guaranteed: a late sweep tick on a loaded host, and the provider's stop, add to it. No new timer is added.
- **Never:** never stops.
- **Unviewed runs:** main's release already stops them at release.

**Case matrix and revert table.** As D2, with these changes:

- Case 14: "second admission between founding and release → count ≥ 1, no mark".
- Case 15: "duplicate release → no-op; `markedAt` unchanged".
- Case 17: "the founded submission re-dispatched to a replacement child → marks the child its fence names, only if
  the count is still 0".
- Case 19 (new): "a runner whose conversation never started → `release(sessionId)` without a token, main's
  behavior".
- Case 20 (K8): a runner-entry deferred start (the gate deferred) gets no token and main's release.
- Case 21 (K8): a timeout before the create returns. The late start offers into a sealed slot: no mark, the turn is
  stopped as on main, and the release was already issued.
- Case 22 (K8): the host is replaced between create and release. Step 1 is main's; step 2 is skipped.
- Case 23 (K7): a viewed finished run at the 30-minute setting stops on a tick at the 2-minute boundary, and on a
  normal 5-minute tick. It fails if the precheck or the guard also requires the 30-minute window.
- Case 24 (K8): a type test that `startBotSession` still returns `Promise<string>`, and that no RPC create result has
  `host`.
- Revert row "Baseline ignored": fails case 14.
- New revert row "Guard also requires the ordinary window": fails case 23.
- New revert row "Late offer accepted after seal": fails case 21.
- New revert row "Duplicate release resets `markedAt`": fails case 15.

## 3. State machine: a worker held with an open or retained Dispatch

| State       | Facts                                                               | Worker axis                                                        | Process axis (main) |
| ----------- | ------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------- |
| LIVE        | Lease `live`, child attached                                        | live                                                               | live                |
| ASLEEP      | `restValid`, proven exit, held                                      | live + `agentAsleep` ("· Sleeping")                                | `exited`            |
| WAKING      | The lease is reserved at a new fence (marker stale)                 | main: `unverifiable` "still starting"                              | `unverifiable`      |
| WAKE_FAILED | A failed start or adjudicated crash; the fence moved (marker stale) | main: `exited` (recover, "Stopped unexpectedly") or `unverifiable` | as main             |
| EXITED      | Not held, or no valid marker                                        | as main                                                            | as main             |

Transitions:

- **ASLEEP → WAKING:** an admitted send, or restored mail through §2.1(g).
- **WAKING → LIVE:** the new owner is proven (`proveAgentSessionOwner`, `agent-session-lease-transitions.ts:139-183`).
- **WAKING → WAKE_FAILED:**
  - The submission settles with its failure row.
  - The coordinator gets the existing chat-worker error report.
  - The surfaces show the failure (should-fix N-4).
  - An earlier-run `restartFailed` fails its Dispatch once, as on main (`chat-worker-error-escalation.ts:173-224`).
- **WAKE_FAILED → WAKING:** the next ordinary mail. Restored mail does not retry it.
- **ASLEEP → EXITED:** the tab is retired, or the worker is released.
- **Quit while ASLEEP:** after restart it is still ASLEEP. The record is unchanged and the fence has not moved.

## 4. Surfaces touched

| PR  | Surface                                                                                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `restedAt` write and `restValid` (view form plus raw adapter); `restMark` on the idle-sweep and outgrown stops, and `child.close.restMark`; settlement eligibility and `lastEndedChild.rested`; the event-recovery spread |
| 1   | Overlay sites, rows 9-17; `sessionActivityEvidence` asleep arm                                                                                                                                                            |
| 1   | `projectOrchestrationFleetWorker` rules                                                                                                                                                                                   |
| 1   | Tray and Dock `agentAsleep`; renderer suffix and tooltip                                                                                                                                                                  |
| 1   | Restored-mail sites 1-3                                                                                                                                                                                                   |
| 2   | `openDispatchHold`; the sweep hold split; the §2.2(5) policy selection; the guarded periodic cut                                                                                                                          |
| 3   | Main-only create variants with `host`; `startBotSessionReceipt` (string `startBotSession` kept); `RunAgentSlot`; `release(sessionId, runAgent?)` and its 4 callers; `restRunAgent`, quiet, window and cut                 |

## 5. Alternatives (new in D3)

1. **Change `observeStructuredSession` itself (D2).** Rejected (R1): it is exit proof, and it has no custody.
2. **Clear the marker on live proof (D2).** Rejected (R3): a build unaware of the field never clears it.
3. **An epoch field on the record.** Not needed: fence equality with matching evidence gives the same protection
   without a new field.
4. **Keep "Sleeping" through a failed wake (D2).** Rejected: it hides the failure.

## 6. Tests

Each test fails first on main, or on its parent PR.

**PR 1:**

- **C1.** A worker rested through the real lifetime:
  - `restedAt` is written;
  - the process functions are unchanged (`exited`);
  - Fleet live + `agentAsleep`, next action `none`, derived fields per §2.1(d);
  - tray `working` + `agentAsleep`;
  - Dock from the row + `agentAsleep`;
  - worker-show `observation.status:'exited'` + `agentAsleep`.
- **C2.** With the tab retired, or with custody unreadable (an unreadable tab index): today's readings.
- **C3.** Unexpected exit, user Stop, user close, quit and a failed start never write the marker.
- **C4.** Release of an asleep worker: main's structured receipt. Direct close and workspace-sleep settlement are
  tested separately.
- **C5.** The remote producer is unchanged: a fixture remote attachment over a structured incarnation, with a valid local marker, reads exactly main's `status` and carries no `agentAsleep`.
- **C6.** The `withStructuredLiveness` upgrade re-projects: derived fields agree with C1. `connector-worker-activity`
  reads it as not exited.

  C1 and C6 (K5) assert the final normalized projection objects for:
  - a retained waiting row;
  - a stale `working` row with model wait and background wait.

  Both go through `sessionActivityEvidence`.

- **C7.** Rest → sink failure, a failure after a delivered kill, and a failed first lease write then retry.
- **C8 (R1).** None of these become asleep, and every process consumer (rows 1-8) stays exactly main's reading:
  - released with null evidence;
  - reserved with a recorded owner;
  - recovering;
  - a failed acquisition with an unproven exit;
  - adjudication of a reserved lease.
- **C10.** Earlier-run `restartFailed` fails the Dispatch once.
- **C11.** Stop of an asleep worker: main's receipt.
- **C12.** Reference agents report `live`.
- **C13.** Grep pin on the known direct caller and overlay list, including row 20 (a tripwire, not a completeness
  proof).
- **C17 (F-5).** Stop all, provider switch and rewind stop with `resting: true` but no `restMark`, and never write the
  marker. Outgrown retirement and the idle sweep do write it.
- **C18 (K3).** Row 13:
  - a missing database or a missing custody row gives main's reading;
  - `canResume` is never computed for an asleep worker;
  - the custody read is not made when the marker is invalid (asserted by a counting fake).
- **C14 (R3).** Through the unchanged stored-form codec:
  - new rest → old-build live proof at a higher fence with the field preserved → unexpected exit → new build: not
    asleep;
  - a worker rested before the upgrade (no field): `exited`.
- **C15 (K2).** For an asleep worker, worker-control read keeps main's `liveness` and `status.liveness`, and
  `structured-worker-terminal-read` keeps main's `exited` terminal state. Both add `agentAsleep: true`, and they agree.
- **C16.** The `/clear` successor of an asleep worker: the overlay reads the successor's record, and the root's stale
  marker never applies to the successor.
- **W1.** Mail to `dispatch:<id>` and to the worker handle: one cold attach on the same handle chain, one submission,
  presence `working`.
- **W1b.** Two mails at once to an asleep worker: one attach, both delivered in order.
- **W2.** A new task to an asleep worker with an open tab is delivered `follow_up` and starts the agent.
- **W4 (R2).** Through the real database access, redrive and coordinator chain, after a simulated restart:
  - exactly one attempt for an asleep held worker with an open Dispatch, and one for a completed-but-retained one;
  - zero attempts for a released, retired, other-host, never-rested or failed-wake (fence moved) worker;
  - the `beforeRun` re-check refuses when eligibility lapses between the classifier and the send.

**PR 2:**

- **S1.** Lapses at `2 × window`. On main it holds forever.
- **S2.** Kind-1 holds hold and touch.
- **S3.** Never holds forever; 4 h holds 8 h; the stop lands within one tick after the lapse.
- **S4.** These are `'holds'`:
  - `starting`, `stopping` and `stop_unknown`;
  - no provider handle;
  - `acp`, `pi`, `omp`;
  - remote-owned.
- **S5.** `release`, `release(anyway)` and workspace sleep are unchanged.
- **S6.** The guarded cut keeps the agent (`kept`) in each of these cases:
  - ingress in the gap after `confirmIdle`;
  - a committed row in that gap;
  - a send during the provider stop: it waits, then exactly one attach;
  - a switch to Never during `confirmIdle`.

  In addition:
  - an unproven exit skips `closeConversation`;
  - a child with `close` set is stopped by main's unguarded call and never reported `kept`;
  - the next tick rejoins a pending close (K4).

- **S8 (K7).** The §2.2(5) precedence holds for every pair of policies. A precheck that rejects does not touch.
- **S7.** An unpublished in-agent timer is cut after the hold. A timer published as child work holds.
- **W3.** Waking a `start_unknown` worker confirms its start. Otherwise `start_unknown` stays `'holds'`.

**PR 3:** cases 1-19 and the revert table (§2.3).

## 7. Risks

- **Cold-start latency.**
- **Broadcast wake bursts:** bounded by the redrive batch on restart, and unbounded otherwise, as today.
- **Brief "Status unavailable" during a wake:** main's start reading.
- **Version skew:** additive fields only. An unaware writer invalidates the marker, which fails safe.
- **Restart worst case:** one extra hold per restart.
- **Visible copy:** needs Jinjing's go-ahead.

## 8. Migration and PR plan

- **Migration:** none. `restedAt` is an optional passthrough field written only by new rests. It is never rewritten
  or cleared.
- **PRs:**

  | PR  | Content             | Size (estimate)                 | Merge                                   |
  | --- | ------------------- | ------------------------------- | --------------------------------------- |
  | 1   | Contract            | about 800-1000 lines with tests | Needs Jinjing's go-ahead (user-visible) |
  | 2   | Stuck-Dispatch rest | about 300 lines                 | Non-UI                                  |
  | 3   | Finished-run rest   | about 600 lines                 | Non-UI                                  |

- **Performance (code reasoning):**
  - one in-memory fence compare per exited worker at each overlay site;
  - row 13 adds one SQLite point read by handle (`getWorkerTerminalResourceByHandle`) per exited worker _with a
    valid marker_, per Fleet publication. Workers without a valid marker add none (K3);
  - the marker write is folded into an existing transition;
  - the sweep drops a per-tick touch for Dispatch-only holds;
  - one SQL read per open-Dispatch session per tick for `openDispatchHold`, the same shape as today's
    `structuredWorkerOwesWork` and replacing it in the sweep;
  - the cut adds 4 in-memory reads;
  - PR 3 adds one journal point read per eligible release;
  - restored-mail eligibility adds one record read per restored mailbox;
  - no new timer, scan, query shape or index.

## 9. Comparable products (private; unchanged from D2)

Devin suspends sessions for `inactivity` and resumes them on a message. Copilot's coding agent runs one session per
task and resumes context on the next comment. Cursor resumes on a message, with reported wake failures. Labels:
Devin says "suspended", Slack says "snoozed", and none puts the wake condition in the label. See `DESIGN-D2.md` §9
for the links.

## 10. Dispositions

| Finding                                                      | Disposition                                                                                                                                                                                            |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1                                                           | The process functions are unchanged. The overlay applies only on a proven exit, in readers that hold custody (§2.1(c)). C8 covers it.                                                                  |
| R2                                                           | Three restored-mail sites, one predicate, stated rate. Failed wakes are excluded. W4 runs through the real chain (§2.1(g)).                                                                            |
| R3                                                           | Fence-bound validity with matching evidence; no clear (§2.1(a)). C14 covers downgrade and upgrade.                                                                                                     |
| R4                                                           | Founding path facts, token from the create result, baseline 0 by construction, proof in existing fields, the runners' token plumbing, release without a token (§2.3). Cases 14, 15, 17 and 19.         |
| N-4: failed wake invisible                                   | WAKE_FAILED reads main's failure (§3).                                                                                                                                                                 |
| Pinned list incomplete; producer misnamed                    | Rows 4 and 17 added; the real remote producer is the PTY-only `observeRemoteAttachmentLiveness` (rows 18-19), so federated readings stay main's and federated `agentAsleep` is a Path 1 item; C5, C13. |
| PR 2 cut's three parts; eligibility not visible to the sweep | §2.2(4); `openDispatchHold` (§2.2(2)).                                                                                                                                                                 |
| D2-SOL-4                                                     | Duplicate release is a no-op (§2.3).                                                                                                                                                                   |
| D2-SOL-6                                                     | One projection site; re-projection (§2.1(d), row 15).                                                                                                                                                  |
| D2-SOL-7, N2                                                 | Timing, cap and restart worst case stated (§2.2(3), §2.3).                                                                                                                                             |
| `atRest` name collision                                      | Renamed `agentAsleep` (§2.1(d)).                                                                                                                                                                       |
| Missing tests                                                | W1b, C15, C2 (unreadable index), S7, C16, C5.                                                                                                                                                          |
| Brief deviation                                              | `observeStructuredSession` stays process-only, per R1 (header). Reported to Eng - Perf.                                                                                                                |

## 11. D3 conditions (chair, msg_08edab91b4d7)

| Condition | Gates | Disposition                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K1        | PR 1  | Restricted to structured-worker custody: worker-handle mailboxes, and `dispatch:` mailboxes whose open Dispatch's assignee is a structured worker, through `workerMailCustody`. Run, session-address and chat-assigned `dispatch:` mailboxes are never eligible, so recovery starts no non-worker chat (§2.1(g); corrected after C1-1). W4 has zero-attempt cases, the chat-assigned Dispatch included. No widening, so nothing for Jinjing |
| K2        | PR 1  | Rows 11 and 12 keep main's process-valued fields and add `agentAsleep` beside them. `:235` is a process read and is unchanged (C15)                                                                                                                                                                                                                                                                                                         |
| K3        | PR 1  | The read is named (`getWorkerTerminalResourceByHandle`) and ordered last. A missing database or row is not asleep. The overlay sits before `canResume`. `restValid` is specified on the conversation view, with a raw-record adapter. The point read is counted in §8 (row 13; C18)                                                                                                                                                         |
| K5        | PR 1  | `sessionActivityEvidence` gets the `asleep` arm with the same exclusion. C1 and C6 assert the final objects (§2.1(d))                                                                                                                                                                                                                                                                                                                       |
| K6        | PR 1  | Row 20 added; C13 reworded as a tripwire. F-5: the `restMark` field limits the marker to inactivity stops (§2.1(b), C17). F-6: the predicate takes the mailbox handle (§2.1(g)). F-7: main-only create variants, and RPC results are unchanged (§2.3, case 24). F-8: the token plumbing goes through `runRegistered` and `startTidyUpTurn` via `RunAgentSlot`. F-9: step 1 is main's exact registry call                                    |
| K4        | PR 2  | The snapshot is taken before `owesWork`'s first await. A closing child goes through the unguarded stop, and the next tick rejoins (§2.2(4), S6)                                                                                                                                                                                                                                                                                             |
| K7        | PR 3  | The policy table with precedence and Never. The precheck and guard use the selected policy only. Case 23. Timing is restated as not guaranteed (§2.2(5), §2.3)                                                                                                                                                                                                                                                                              |
| K8        | PR 3  | Main's late-start cleanup is kept, and late results are excluded through a sealed `RunAgentSlot`. Cases 20-22. `startBotSession` keeps its string API, and a receipt helper is added for the automation entry only                                                                                                                                                                                                                          |
