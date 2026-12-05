# Resting workers, then stop agents held by stuck Dispatches and finished bot runs: design D3

Eng - Perf item 3415. This is a private design record, not PR text.

- **Base:** stablyai/orca `origin/main` 6b1feccfbbee.
- **Guides:** devex `bots/engineering.md` and `bots/company_guide.md` (2026-12-05).
- **Earlier rounds** (Team Eng Reviewer, the M4 chair, item 1392; Fable 5.2 high plus Sol 6.1 medium):

  | Round | File | sha256 | Head | Verdict |
  | --- | --- | --- | --- | --- |
  | D1 | `DESIGN-D1.md` | 3cc6333c… | 29f6455d | REVISE, B1-B6 |
  | D2 | `DESIGN-D2.md` | f6c16ed2… | 1b01dd5f | REVISE, R1-R4 plus should-fix |

  The UX verdict is in `UX-D1.md`.
- **This revision** closes R1-R4 and answers each should-fix. §10 maps every finding.
- **No runs:** nothing was built or run. The host load was above 100, so everything here comes from reading the
  source.

**The biggest change since D2 (R1).** `observeStructuredSession` stays exactly main's process verdict. "Resting" is a
first-class *worker* state, computed as an overlay in the worker-level readers that already hold custody. The brief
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

**(b) Eligibility, decided at child end (unchanged from D2; B4 was closed).**
- In `endExitedStructuredAgentSessionChildUnderSerialize`:

  `rested = expected && !failedClose && !close?.failure && !exit.failure && close?.cause === 'evict'
  && close.resting === true && !exitedDuringStartup`

- The sink-failure rewrite (`structured-agent-session-event-recovery.ts:119-140`) drops `resting`.
- The decision is carried in `lastEndedChild.rested` for retry releases. Paths with no `lastEndedChild` never write
  the marker.

**(c) The process axis is unchanged; the worker overlay is new (R1, B2).**
- `observeStructuredSession`, `observeStructuredWorker`, `structuredSessionCloseSettled`, `chatWorkerRunLiveness`
  and `inspectTerminalProcessIncarnationLiveness` are **byte-identical to main**.
- New pure helper, in the worker-level module:

  `structuredWorkerAsleep(record, processStatus, held) = processStatus === 'exited' && restValid(record) && held === true`

  - The overlay is applied only on a *proven* exit. `unverifiable`, which includes null evidence, reservations and
    recovering leases, never becomes asleep (R1).
  - `held` is the custody verdict the caller already computed through `structuredWorkerAddressable`
    (`structured-worker-custody.ts:103-122`) or `holdStructuredWorker`. That is the same predicate as mail routing.
    An unreadable tab index or ownership gives `null`, which is not asleep.

Consumer audit. A grep test (C13) pins every caller of the process functions and every overlay site.

| # | Caller | Axis | After |
| --- | --- | --- | --- |
| 1 | `structuredSessionCloseSettled` (`structured-worker-authority.ts:239`) | process | unchanged |
| 2 | `closeStructuredAgentSessionChild` (`structured-agent-session-close.ts:95,111,117,144`) | process | unchanged |
| 3 | Worktree teardown (`structured-session-worktree-teardown.ts:101,184-185`) | process | unchanged |
| 4 | `inspectTerminalProcessIncarnationLiveness` (`terminal-resize-listeners.ts:79`) → `worker-release-proven-exit.ts:39`, `stopped-worker-terminal-release.ts:117` | process | unchanged |
| 5 | `closedChatWorkersForSession` (`chat-assignee.ts:105,119`) | process | unchanged |
| 6 | `chatWorkerRunLiveness` (`chat-worker-runtime-events.ts:38`) | process, lease | unchanged |
| 7 | `single-worker-stop.ts:168` | process plus addressable | unchanged |
| 8 | Release completion (`worker-release-completion.ts:108,215-224,247,281`) | custody, orthogonal | unchanged |
| 9 | `inspectSessionWorker` (`session-worker-observation.ts:57-60`), which holds `hold` | overlay site | `status` unchanged (process); adds `agentAsleep: true` when the overlay holds |
| 10 | `inspectWorkerTerminal` (`worker-observation.ts:45`) and `exposeObservation` (`:141-150`) | carries row 9 | adds `agentAsleep` |
| 11 | worker-control show/read (`worker-control.ts:77,235,258,305`) | worker, CLI JSON | `liveness: 'live'`, `agentAsleep: true` when row 10 has it; otherwise unchanged |
| 12 | `structured-worker-terminal-read.ts:60`, which holds `hold` | overlay site | terminal state `running` when asleep; must agree with row 11 (C15) |
| 13 | `createSessionWorkerLivenessReader` (`session-worker-liveness.ts:136,150,193`), which holds the worker subject plus a custody read | overlay site | `FleetSessionObservation {status:'asleep', activity?}` |
| 14 | Its users: Fleet (`worker-list-projection.ts:140`, `worker-observation.ts:229`), Crew (`crew-party-snapshot.ts:61`, `runtime-agent-orchestration-projection.ts:116,200`), Dock (`worker-dock-activity.ts:159`) | worker | via row 13 and §2.1(d) |
| 15 | `withStructuredLiveness` (`session-workers-method.ts:228-250`; callers `:153`, `connector-worker-activity.ts:91`) | worker | re-projects through `projectOrchestrationFleetWorker`, not a liveness patch (D2-SOL-6) |
| 16 | `observeChatAssignee` callers (`session-worker-liveness.ts:136`, `chat-assignee-admission.ts:50`, `chat-task-delivery.ts:46`, `worker-follow-up-choice.ts:92`) | chat reach | unchanged (a reachable chat is already `live`) |
| 17 | `runtime-reference-agents.ts:102` | worker | `live` when asleep (it holds the record; custody through `structuredSessionMailReach`, which it already computes at `:90-92`) |
| 18 | Remote producer `observeRemoteAttachmentLiveness` (`legacy-remote/federation-attachment-observation.ts:89-125`), forwarded by `federationFleetSnapshot` (`federation-control.ts:33-65`) and remote worker-show (`:115-135`) | wire | **unchanged.** It reads the PTY attachment (`showTerminal`, `isRemoteAttachmentProcessCurrent`, `checkTerminalAgentPresence`); its only structured call (`inspectTerminalProcessIncarnationLiveness`) proves absence after a reboot and stays a process read. No remote structured rest produces a new reading |
| 19 | Home readers `applyFederatedFleetObservations` (`federated-fleet-snapshot.ts:253-261`), `federated-worker-show.ts:45-55` | wire | unchanged. A federated `agentAsleep` is out of scope (Path 1 follow-up, if remote structured workers ever rest) |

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

`restedWakeEligible(sessionId) = host installed && !shutting down && target resolved (resolveTarget, i.e. held custody) && record on this host's store && processStatus(observeStructuredSession) === 'exited' && restValid(record)`

1. **Classifier** (`restored-mail-redrive.ts:288-309`). Before the `released → 'none'` branch, an eligible session
   returns a new `'rested'`.

   The tick (`:257-267`) launches `'running'` and `'rested'` alike. `'rested'` means "eligible to deliver"; it does
   not prove a running process.
2. **Final guard** (`structured-mailbox-pointer-host.ts:277-285`). `beforeRun` admits when the agent is running
   *or* `restedWakeEligible` still holds at that instant. It is re-checked there.
3. **Escalation retry choice** (`structured-mail-card-admission.ts:70-73`). `retryRefusal` treats an eligible
   session as not needing a running agent.

Bounds:
- **Rate:** launches use the redrive's existing batching, at most 8 per 500 ms tick.
- **Total:** bounded by the held rested workers that hold unread restored mail.
- **Cold starts** are not otherwise rate-limited, as for any mail wake today. This is stated, not changed.
- **A failed wake is deliberately not retried by restored mail.** Its fence moved, so it is not eligible. The next
  ordinary mail retries it.

Test W4 enters through the real database access, redrive and coordinator chain, and asserts exactly one attempt per
eligible session.

### 2.2 Stuck-Dispatch rest (PR 2)

**(1) Hold split** (unchanged from D2). The sweep alone splits `owesWork`:
- Kind-1 holds hold and touch, as main does:
  - queued or delivering work;
  - an active turn;
  - `childWorkOpen`;
  - `providerHoldsDispatch`;
  - an actionable prompt.
- An open Dispatch holds *without touching* while `now − lastActivityAt < dispatchHoldMs`.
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
- **Snapshot point.** The snapshot is taken in the *second* serialized section, after `confirmIdle` returns
  (`idle-sweep.ts:160-172`). Facts from the first section are stale across that unserialized await. The snapshot
  holds:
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
  - the hold or window still elapsed under the live setting (Never vetoes).

  The lifetime's own `hasPendingIngress` check precedes it.
- **Result.** A closure flag records whether `onlyIf` admitted the cut.
  - **`'stopped'`**: admitted, and `session.child !== child` after the call. Then `closeConversation` runs.
  - **`'kept'`**: not admitted. The sweep touches and returns, with no `closeConversation`.
  - **Unproven exit:** it throws (main), leaves `child.close` set and skips `closeConversation`. The next tick takes
    main's closing-child route.
- This applies to every periodic stop of a running child. `release()` is unchanged.

### 2.3 Finished bot run rest (PR 3) (R4, B5)

**Founding path, as it is.**
- `startBotSession` (`bot-chat-session.ts:244-296`) creates the chat *at rest* (`atRest: true`) with a
  `firstMessage`.
- The founding receipt has no submission session, so `admittedSendCount` does **not** count the opening
  (`agent-session-founding-store.ts:23-33`; `agent-session-store-transactions.ts:174,230-232`). The counter is
  in-memory and per host instance.
- The agent starts later, from `wakeDelivery`, which hands over the founded submission.

**Token.**
- `createBackgroundStructuredAgentSession` and `createStructuredAgentSessionForWorktree` return the host instance
  they used on `ok` (`created.host`). It is captured inside the create, not re-read from the registry.
- `startBotSession` returns `{ sessionId, runAgent? }`. `runAgent = { sessionId, host: created.host, opening: clientMessageId }`
  is set only when `created.ok` and a first message was founded.
- **Baseline: 0, by construction.** The founding admits nothing. Any later admission, whether client, mail, drain of
  another queued message or compact, makes the count ≥ 1. A host restart gives a new instance, and the token refuses
  it.
- The token is not minted when the create refused, or when the session already existed without the founding.

**Release.** The signature is `release(sessionId, runAgent?)`, and the call is unchanged without a token.

| Caller | How it gets the token |
| --- | --- |
| Dispatcher take+new (`bot-automation-launch.ts:245-247`) | Holds the `send` and passes `send.runAgent` |
| Look around (`bot-look-around-runner.ts:224-236,278`) | Declares `let runAgent` in `run()`'s scope. The `start` closure assigns it when `startConversation` resolves. The `finally` passes it to `release` and wraps the `unsettled.finish` closure with it. A run whose conversation never started has none. |
| Tidy up (`bot-memory-tidy-up-runner.ts:157,318-324`) | Same as Look around |
| Deferred prune (`bot-unsettled-sessions.ts:14,30`) | Stores the wrapped closure |

**Steps, in order:**
1. `await host.releaseIdleSession(sessionId)`, byte-identical to main. With a token, it runs on `runAgent.host`;
   otherwise on the registry host, as main does.
2. If there is a token, `runAgent.host.restRunAgent(runAgent)`.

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
- **Window:** in the periodic tick only, `min(idle window, 2 min)` from `quietSince`.
- **Cut:** the guarded cut of §2.2(4), plus `onlyIf` requiring the mark is current, the quiet still elapsed, and
  `!heldSends().size`.
- **Timing:** on the 5-min tick, a quiet viewed run stops 2-7 min after its last activity. No new timer is added.
- **Never:** never stops.
- **Unviewed runs:** main's release already stops them at release.

**Case matrix and revert table.** As D2, with these changes:
- Case 14: "second admission between founding and release → count ≥ 1, no mark".
- Case 15: "duplicate release → no-op; `markedAt` unchanged".
- Case 17: "the founded submission re-dispatched to a replacement child → marks the child its fence names, only if
  the count is still 0".
- Case 19 (new): "a runner whose conversation never started → `release(sessionId)` without a token, main's
  behavior".
- Revert row "Baseline ignored": fails case 14.
- New revert row "Duplicate release resets `markedAt`": fails case 15.

## 3. State machine: a worker held with an open or retained Dispatch

| State | Facts | Worker axis | Process axis (main) |
| --- | --- | --- | --- |
| LIVE | Lease `live`, child attached | live | live |
| ASLEEP | `restValid`, proven exit, held | live + `agentAsleep` ("· Sleeping") | `exited` |
| WAKING | The lease is reserved at a new fence (marker stale) | main: `unverifiable` "still starting" | `unverifiable` |
| WAKE_FAILED | A failed start or adjudicated crash; the fence moved (marker stale) | main: `exited` (recover, "Stopped unexpectedly") or `unverifiable` | as main |
| EXITED | Not held, or no valid marker | as main | as main |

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

| PR | Surface |
| --- | --- |
| 1 | `restedAt` write and `restValid`; `child.close.resting`; settlement eligibility and `lastEndedChild.rested`; the event-recovery spread |
| 1 | Overlay sites, rows 9-17 |
| 1 | `projectOrchestrationFleetWorker` rules |
| 1 | Tray and Dock `agentAsleep`; renderer suffix and tooltip |
| 1 | Restored-mail sites 1-3 |
| 2 | `openDispatchHold`; the sweep hold split; the guarded periodic cut |
| 3 | Create result `host`; `startBotSession` token; `release(sessionId, runAgent?)` and its 4 callers; `restRunAgent`, quiet, window and cut |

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
- **C13.** Grep pin on the caller and overlay list.
- **C14 (R3).** Through the unchanged stored-form codec:
  - new rest → old-build live proof at a higher fence with the field preserved → unexpected exit → new build: not
    asleep;
  - a worker rested before the upgrade (no field): `exited`.
- **C15.** worker-control read and `structured-worker-terminal-read` agree for an asleep worker.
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

  In addition, an unproven exit skips `closeConversation`.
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

  | PR | Content | Size (estimate) | Merge |
  | --- | --- | --- | --- |
  | 1 | Contract | about 800-1000 lines with tests | Needs Jinjing's go-ahead (user-visible) |
  | 2 | Stuck-Dispatch rest | about 300 lines | Non-UI |
  | 3 | Finished-run rest | about 600 lines | Non-UI |
- **Performance (code reasoning):**
  - one record read and a fence compare per worker overlay;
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

| Finding | Disposition |
| --- | --- |
| R1 | The process functions are unchanged. The overlay applies only on a proven exit, in readers that hold custody (§2.1(c)). C8 covers it. |
| R2 | Three restored-mail sites, one predicate, stated rate. Failed wakes are excluded. W4 runs through the real chain (§2.1(g)). |
| R3 | Fence-bound validity with matching evidence; no clear (§2.1(a)). C14 covers downgrade and upgrade. |
| R4 | Founding path facts, token from the create result, baseline 0 by construction, proof in existing fields, the runners' token plumbing, release without a token (§2.3). Cases 14, 15, 17 and 19. |
| N-4: failed wake invisible | WAKE_FAILED reads main's failure (§3). |
| Pinned list incomplete; producer misnamed | Rows 4 and 17 added; the real remote producer is the PTY-only `observeRemoteAttachmentLiveness` (rows 18-19), so federated readings stay main's and federated `agentAsleep` is a Path 1 item; C5, C13. |
| PR 2 cut's three parts; eligibility not visible to the sweep | §2.2(4); `openDispatchHold` (§2.2(2)). |
| D2-SOL-4 | Duplicate release is a no-op (§2.3). |
| D2-SOL-6 | One projection site; re-projection (§2.1(d), row 15). |
| D2-SOL-7, N2 | Timing, cap and restart worst case stated (§2.2(3), §2.3). |
| `atRest` name collision | Renamed `agentAsleep` (§2.1(d)). |
| Missing tests | W1b, C15, C2 (unreadable index), S7, C16, C5. |
| Brief deviation | `observeStructuredSession` stays process-only, per R1 (header). Reported to Eng - Perf. |
