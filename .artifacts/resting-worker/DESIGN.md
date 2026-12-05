# Resting workers, then stop agents held by stuck Dispatches and finished bot runs: design D2

Eng - Perf item 3415. This is a private design record, not PR text.

- **Base:** stablyai/orca `origin/main` 6b1feccfbbee.
- **Guides:** devex `bots/engineering.md` and `bots/company_guide.md`, as read on 2026-12-05.
- **Rounds so far:**
  - D1: `DESIGN-D1.md`, sha256 3cc6333c…f272, head 29f6455d. Team Eng Reviewer (M4 chair, item 1392) returned
    REVISE with 6 blocking findings (B1-B6), should-fixes S1-S7 and SOL-5, and notes N1-N4.
  - UX-D1: `UX-D1.md`. UX Designer decided the label.
- **This revision:** it closes every D1 finding. The table in §10 maps each finding to its place here. The
  bot-run algorithm from the private D5 materials is now inlined in §2.3, so this file stands alone.
- **No runs:** nothing was built or run. The host load was 87-180 (1-minute average), so everything here comes
  from reading the source.

## 1. Root cause (unchanged from D1)

**R1. A deliberate rest reads as death.**
- Every agent stop releases the lease with `deathEvidence` (`agent-session-surface-release-transition.ts:37-58`).
  That covers the idle sweep (`conversation-lifetime.ts:198`), the outgrown retirement (`host-delivery.ts:133`,
  which rests open-Dispatch workers since #57205), rewind and provider switch.
- `observeStructuredSession` (`structured-worker-authority.ts:267-296`) reads a released lease with evidence as
  `exited`.
- That reading reaches the Fleet next action `recover`, the worker tray `stopped`, the Dock "Stopped
  unexpectedly", Crew attention, and worker-show/worker-read.
- On main this already happens to outgrown-retired workers.

**R2. A stuck Dispatch holds the agent forever.** `structuredWorkerOwesWork` treats any `pending`/`dispatched` row
as owed work (`structured-worker-custody.ts:128-144`). The sweep then touches the quiet clock every tick
(`idle-sweep.ts:197-201`), so the agent never stops.

**R3. A finished background bot run keeps its agent for the full window while viewed** (`idle-sweep.ts:121-130`).

## 2. Design

### 2.1 Contract (PR 1)

**(a) The marker lives on the record, outside death evidence (B1).**
- New optional record field `restedAt?: { at: number; ownerFence: number; releasedFence: number }`.
  `ownerFence` is the fence of the owner that rested. `releasedFence` is the lease fence that the release
  transition produced.
- It sits next to the existing `sleptAt` (`agent-session-record.ts:155-156`). Like `sleptAt`, it is unvalidated
  passthrough, and a malformed value is dropped on read: the reader accepts it only if both members are
  non-negative safe integers (all three members).
- **Written** atomically in the same `release-surface` record transition that releases the rested owner. The
  command gains `rested?: true`, and the transition sets
  `restedAt = { at: now, ownerFence: <old fence>, releasedFence: <new fence> }`.
- **Cleared** only by the transition that proves a *new* owner live, i.e. when `new-owner-proving` completes and
  the lease becomes `live` with an `ownerProcess`. The clear is fence-checked: the new fence must be greater than
  `ownerFence`.
- **Not cleared** by:
  - a reservation (which nulls `deathEvidence`, `agent-session-reservation-admission.ts:281`);
  - a failed start (`agent-session-acquisition-failure-settlement.ts:96-182`);
  - adjudication of a crash while reserved (`agent-session-lease-adjudication.ts:271-289`);
  - a later exit.
- **Why not `sleptAt`'s rule** (cleared on the next admitted send, `agent-session-store-mutation.ts:218-224`):
  an admission precedes the start, so a failed start would lose the rest, which is exactly B1.
- **Why not death evidence:** every one of the paths above rewrites or nulls it.
- **Scope check (Path rule):** the marker touches only the record and the two transitions. No lease shape change,
  so no Path 1 split is needed.

**(b) Effective-rest eligibility, decided once at child end (B4, S2).**
- In `endExitedStructuredAgentSessionChildUnderSerialize` (`structured-agent-session-child-exit.ts:111-320`):

  `rested = expected && !failedClose && !close?.failure && !exit.failure && close?.cause === 'evict'
  && close.resting === true && !exitedDuringStartup`

- `resting` moves from the stop ending (`host-stop-event.ts:23`) onto `child.close` (`host-lifetime.ts:95`).
- **Precedence:** any failure, any unexpected exit and any startup exit beat `resting`.
- The journal-sink-failure rewrite (`structured-agent-session-event-recovery.ts:119-140`) spreads the existing
  close. It now explicitly drops `resting`, and its end is `expected: false` with `failure: hostFault`. Either way
  it is never rested.
- **The decision is carried into `recordProviderChildEnd` → `lastEndedChild.rested`.** Every retry release reads
  it from there, so a failed first lease write retries with the same decision. The retry paths are:
  - leftover settlement;
  - stale-state settlement;
  - dead-generation settlement;
  - the next-open retry.
- **A release with no `lastEndedChild`** never writes the marker. Examples: recovery after a process restart, and
  adjudication. The reading then stays as today (`exited` or `unverifiable`): it fails safe, never a false rest.
- **Coverage (S3):** the marker is written for every deliberate rest of any chat. It is a chat-level fact that
  costs one field in a release write that already happens. Only worker readers interpret it. Ordinary chats and
  bot chats are unaffected.

**(c) Observation and two axes (B1, B2, S3).**
- `StructuredWorkerObservation` becomes
  `{status:'live'} | {status:'resting'; waking?: true} | {status:'exited'} | {status:'unverifiable'; reason}`.
- `observeStructuredSession` returns `resting` when all of these hold:
  - `record.restedAt` is set;
  - the session has no attached child whose lease is `live`;
  - the worker is *held*, by the same predicate mail routing uses: `structuredWorkerAddressable`
    (`structured-worker-custody.ts:103-122`), i.e. owned, not released, and tab listed.

  This replaces D1's separate tab test (S3).
- `waking` is set while a start for this session is reserved or under way, i.e. the lease is `reserved`, or
  `host.reads.agentStarting`.
- Not held, or retired → `exited`, as today. No marker → today's reading, unchanged.
- **Process-axis readers** use `processVerdict(o)`, which maps:
  - `resting` → `exited` (a proven exit, and no process);
  - `resting` + `waking` → `unverifiable` (as today's "still starting");
  - everything else unchanged.

  This keeps every process proof byte-identical to main for these readers.
- **Worker-axis readers** use the status directly.

**Consumer audit (B2, SOL-5).** This is every caller of `observeStructuredSession`, `observeStructuredWorker`,
`inspectSessionWorker`, `inspectWorkerTerminal`, `observeChatAssignee`, the session liveness readers,
`withStructuredLiveness` and `chatWorkerRunLiveness` in `src/main` at 6b1feccf. A grep test pins this list, so a new
caller must be classified.

| # | Caller | Axis | Resting gives | Test |
| --- | --- | --- | --- | --- |
| 1 | `structuredSessionCloseSettled` (`structured-worker-authority.ts:239`) | process | settled (`exited`); waking → not settled | C2 |
| 2 | `closeStructuredAgentSessionChild` (`structured-agent-session-close.ts:95,111,117,144`) | process | as `exited` | C2 |
| 3 | Worktree teardown (`structured-session-worktree-teardown.ts:101,184-185`) | process | not live; settled | C9 |
| 4 | `inspectTerminalProcessIncarnationLiveness` (`terminal-resize-listeners.ts:79`) → the release runtime | process | `exited` | C4 |
| 5 | `closedChatWorkersForSession` (`chat-assignee.ts:105,119`) | process, hidden chat | retired, so already `exited` | C2 |
| 6 | `chatWorkerRunLiveness` (`chat-worker-runtime-events.ts:38`) | process (reads the lease, not the observation) | unchanged | C10 |
| 7 | `inspectSessionWorker` → `inspectWorkerTerminal` (`session-worker-observation.ts:34,60`; `worker-observation.ts:45`) | process verdict plus `addressable` (its documented contract) | `status:'exited'`, new `atRest: true` | C1 |
| 8 | Release completion (`worker-release-completion.ts:108,247,281`) | custody, orthogonal (SOL-5) | unchanged route: the structured branch `stopStructuredWorkerForRelease` (`:215-224`), receipt as on main for a structured worker (`closed_agent_terminal`) | C4 |
| 9 | `single-worker-stop.ts:168` | process plus addressable | as `exited` (close or hide its session) | C11 |
| 10 | worker-control show/read liveness (`worker-control.ts:77,235,258,305`) | worker, CLI JSON | `liveness: 'live'`, `atRest: true` (and `exited` stays for `released`) | C12 |
| 11 | `showContextOnlyWorker` / `exposeObservation` (`worker-observation.ts:179`) | worker, worker-show JSON | `observation.status:'exited'`, `atRest:true`; projection live+atRest | C12 |
| 12 | `createSessionWorkerLivenessReader` (`session-worker-liveness.ts:136,150,193`): Fleet, worker list (`worker-list-projection.ts:140`), `worker-observation.ts:229`, Crew (`crew-party-snapshot.ts:61`, `runtime-agent-orchestration-projection.ts:116,200`), Dock (`worker-dock-activity.ts:159`) | worker | `FleetSessionObservation {status:'resting', activity?}` | C1, C5, C6 |
| 13 | `withStructuredLiveness` (`session-workers-method.ts:228-250`; callers `:153` and `connector-worker-activity.ts:91`) | worker | `live`, `atRest` (new arm) | C6 |
| 14 | worker-read terminal state (`structured-worker-terminal-read.ts:60`) | worker | `running` (addressable; mail restarts it) | C12 |
| 15 | `observeChatAssignee` callers (`session-worker-liveness.ts:136`, `chat-assignee-admission.ts:50`, `chat-task-delivery.ts:46`, `worker-follow-up-choice.ts:92`) | chat assignee, mail reach | unchanged; a reachable chat is already `live` (`chat-assignee.ts:34-64`) | none (unchanged) |
| 16 | `worker-follow-up-choice.ts:159` (`openWorkerTerminal`) | terminal workers only | not reached for structured (`:96-117` returns first) | none (unchanged) |
| 17 | `runtime-reference-agents.ts:102` | worker | `live` | C12 |
| 18 | Federated observation (remote → home; `federated-worker-show.ts:25-60`, `federated-fleet-snapshot.ts:253-261`) | wire | see §2.1(d), S1 | C5 |

**(d) Projection, derived fields and federation (S1, S7).**
- `projectLiveness` (`orchestration-fleet-worker-projection.ts:84-90`) gets an exhaustive `resting` arm:
  `{ verdict: 'live', source: 'execution_host', observedAt, atRest: true }`.
- **Derived fields (S7)** never claim a running agent when `atRest`:
  - `stage.activity` is the last kept status row's state, except that `working` becomes `unknown`. A rest only
    happens with no active turn, so a `working` row is stale.
  - `stage.modelWait` and `stage.backgroundWait` are omitted.
  - `evidence.liveStatus` is `'unavailable'`, and `lastObservedAt` is the row's time.
  - The next action is `none` when ready with no pending input or approval (`orchestration-fleet-next-action.ts:72-79`).
  - Attention is not interrupted.
- **Worker tray:** `sessionWorkerState` stays `working` while the Dispatch is open. The new optional
  `OrchestrationSessionWorker.atRest` is absent from older hosts.
- **Dock:** the state is the one the last kept status row gives, or `idle` with no row. The new optional
  `WorkerDockEntry.atRest` is safe because the object schema strips unknown keys, so older clients drop it.
- **Federation (S1):** D1's claim was wrong. A remote sends its worker-show `observation`, which is the process
  verdict (`exited` for a rest). The fix:
  - The remote adds optional `atRest: true` to that observation (`exposeObservation`) and to
    `FederatedFleetObservation`.
  - A new home that sees `exited` plus `atRest` with `exactWorker` applies `live` with `atRest`.
  - An older home ignores the field and shows today's `exited`. That is unchanged for workers rested today. PR 2
    keeps remote-owned Dispatches out of its reaper (§2.2), so it adds no new rests behind an old home.

**(e) Visible copy (UX-D1, decided).**
- Show the hint as an inline muted suffix on the same line, dot-separated: "Waiting on coordinator · Sleeping".
- With no prior label, show just "Sleeping", not "Idle · Sleeping".
- Do not add a second line, and do not make it tooltip-only.
- At narrow widths, truncate the prior label with an ellipsis first. "Sleeping" stays whole.
- Tooltip: "Paused after inactivity. Wakes when messaged or given a task."
- "Mail" does not appear in visible text.
- New copy is two i18n keys. It applies to Dock rows and worker-tray rows where `atRest`.
- **N1 (vocabulary):** the internal name stays `rested`/`atRest`. This avoids colliding with the
  `worker_presence` value `'resting'`, which means the turn ended. Users see "Sleeping", which matches existing
  copy.
- **Jinjing's go-ahead** is needed before PR 1 merges. Eng - Perf asks for it at merge time.

**(f) Wake, including after a host restart (B6, S5).**
- In-process wake is main's path:
  - "Mail reaches agents at rest and starts them" (`structured-worker-authority.ts:1-2`);
  - `sendAgentTurn` → host send → cold attach resumes the provider handle;
  - a structured follow-up on an open tab is delivered in place (`worker-follow-up-choice.ts:99-107`).
- The restored-mail guard refuses to start a non-running agent for mail restored across a restart
  (`restored-mail-admission.ts`; `structured-mailbox-pointer-host.ts:277-285`). It now exempts a session only when
  all of these hold, regardless of Dispatch status:
  - the worker-axis observation is `resting` (not waking) with the worker held;
  - the lease is still `released` at `restedAt.releasedFence`, so no reservation or owner has come since the rest;
  - the record's host scope is this host.
- Released, retired, other-host and non-rested sessions keep the guard.
- **Why this does not reverse the guard's intent** (that recovery starts none): a rested worker was, by
  definition, waiting to be woken by exactly this mail. A worker that was *running* when Orca quit is not
  `restedAt`, and stays under the guard.
- The number of wakes is bounded by the rested, held workers that hold unread restored mail.
- **Mail during a failed wake** follows main's submission path. The admitted submission fails with its failure
  row, and the coordinator gets the existing chat-worker error report (§3).

### 2.2 Stuck-Dispatch rest (PR 2)

**(1) Hold split, in the sweep only.**
- `workspace-sleep`, `provider-switch`, `chat-delete`, `deleted-workspace-chats` and `release()` /
  `release(anyway)` keep `hasOpenDispatch` exactly as today.
- In `tickUnderSerialize` (`idle-sweep.ts:197-201`), `owesWork` without the Dispatch keeps holding and touching,
  as main does. Those holds are:
  - `queuedOrDelivering`;
  - `activeTurn`;
  - `childWorkOpen`;
  - `providerHoldsDispatch`;
  - `actionablePrompt`.
- An open Dispatch holds *without touching* while `now − lastActivityAt < dispatchHoldMs`. After that, the ordinary
  window check runs on the same `lastActivityAt`.

**(2) Hold length (N2).**
- `dispatchHoldMs = 2 × idle window`: 60 min at the default 30; Never stays never.
- Justification as in D1: the hold scales with the user's own tolerance, and a coordinator or human reply
  plausibly lands after one window.
- **Clock source:** `sessions.lastActivityAt`, renewed by journal activity
  (`structured-agent-session-queued-wiring.ts:188`) and by holds of kind (1). After an Orca restart it starts at
  open, so the worst case is one extra hold window.

**(3) Guarded cut (B3).**
- Every *periodic* sweep stop of a running child goes through the lifetime's existing guarded route:
  `stopAgent(id, { cause: 'evict', resting: true, onlyIf })` (`host-lifetime.ts:78-101`).
  - The sweep's `stopAgent` dep becomes `(id, onlyIf) => Promise<'stopped' | 'kept'>`.
  - It returns `'stopped'` only if `onlyIf` admitted the cut and the child is gone.
  - On `'kept'`, the sweep touches and returns before `closeConversation`.
  - This is one call site, a local reuse of an existing guard; it applies to ordinary sweep stops too, which only
    makes them safer.
  - `release()` paths are unchanged. Guarding them is a separate item.
- **Snapshot:** taken under serialization, immediately after the last awaited `owesWork` read and again after
  `confirmIdle` returns. It records:
  - the journal cursor;
  - the physical cursor;
  - `operationalRevision`;
  - `store.admittedSendCount(id)`.
- **`onlyIf`** is evaluated synchronously at the instant `child.close` would be set, after the lifetime's own
  `session.child === child` and `!hasPendingIngress` checks. It requires all of:
  - the same session object and child;
  - `!child.close`;
  - an unchanged cursor, physical cursor, revision and admitted-send count;
  - `!deliveryActive(id)`;
  - `!childWorkOpen(id)`;
  - `!providerHoldsDispatch(id)`;
  - the window still elapsed under the *live* setting (Never vetoes).
- **Proof boundary (kept from D5):** two kinds of write can escape `hasPendingIngress` until they commit:
  writer-lane writes outside sink counting, and unsaved live text. Once committed, they move the cursor. A
  provider event emitted after `child.close` is set belongs to the agent being stopped. Its sink is drained by the
  normal exit settlement, and the next send resumes.

**(4) Eligibility (S4).** The Dispatch-lapsed stop is allowed only when all of these hold:
- **Provider:** `codex` or `claude`. Both publish background work to the host (`childWorkOpen`, via
  `codex-background-task-tracker.ts` and `claude-structured-event-delivery.ts`). ACP agents (confirmIdle only;
  Droid subagents outlive calls), OMP and Pi stay held as today. A per-adapter idle proof that lets them join is a
  separate item (Path 1).
- **Resumable:** `providerHandleChain` is non-empty.
- **Start state:** the Dispatch's worker state is not `starting`. `start_unknown` is eligible only once W3 passes.
- **Locality:** the Dispatch is not remote-owned or federated (S1).

**Main's idle evidence is unchanged.** `confirmIdle`, where an adapter has it, is still asked fresh. The extra proof
for a Dispatch worker is a longer quiet period (≥ 2 windows), plus the cut guard.

### 2.3 Finished bot run rest (PR 3), self-contained (B5, S6)

**Entry and token.**
- `startBotSession` (`bot-chat-session.ts:244-296`) returns `{ sessionId, host, opening }` instead of
  `sessionId`:
  - `host` is the `StructuredAgentSessionHost` instance it created or sent on. It is captured in that call,
    before any await that could observe a host replacement.
  - `opening` is `{ clientMessageId, outcome, admittedAfter }`.
- `admittedAfter` is `host.deps.store.admittedSendCount(sessionId)`, read synchronously in the same host call
  that admitted the opening. It counts the opening itself, so it is ≥ 1. It is the *baseline*.
- `runtimeBotAutomationSessions.startConversation` (`bot-automation-sessions.ts:88-101`) mints
  `runAgent = { sessionId, host, opening: clientMessageId, baseline: admittedAfter }`. It does this only when
  `outcome` is `sent`; with `queued` or unknown there is no token and the run gets the ordinary window.
- The token rides in the run's existing `BotRunSend`, which the run already holds for its lifetime.
- `release(sessionId)` becomes `release(send: BotRunSend)`. All four callers hold that `send`:
  - the dispatcher's take+new path (`bot-automation-launch.ts:245-247`);
  - the Look around runner (`bot-look-around-runner.ts:234-236`);
  - the Tidy up runner (`bot-memory-tidy-up-runtime.ts:302-308`);
  - the deferred prune (`bot-unsettled-sessions.ts:14,30`), which stores the closure over it.
- The module `openings` map from the D5 prototype is gone.

**Release, in order:**
1. `await host.releaseIdleSession(sessionId)`. This is main's call, byte-identical, on the *token's* host, not a
   registry re-read.
2. If `runAgent` is present, `runAgent.host.restRunAgent(runAgent)`.
3. Failures warn; the call never rejects.

**Mark (`restRunAgent`, under the session's serialization).** It does nothing unless all of these hold:
- **Host and chat:**
  - the host is not disposed;
  - this host is the registry's current host (`getStructuredAgentSessionHost() === this`);
  - the session is open on this host.
- **Agent:**
  - `session.child` exists;
  - it is not `starting` and not closing;
  - the record's provider is `codex`;
  - `admittedSendCount(id) === runAgent.baseline`, i.e. no admission after the opening.
- **Proof:** `journal.reads.submission(opening)` returns a submission whose `fence === child.fence`, whose
  acquisition generation equals `child.generation`, and whose state is not `queued`.
- **Re-check after the read:** the same session object and child, and the same count.

If all of that holds, it sets `child.runAgent = { markedAt: now, baseline }`.

**Bounded lifetime.**
- The mark lives on the child object, so it dies with that child on rest, exit, replacement, `sessions.delete`,
  host disposal or process exit.
- The token lives in the run.
- Nothing else is retained, and a run that never releases leaves nothing behind.

**Current (read each tick).** `runAgentQuietSince(id)` returns null, and deletes the mark, unless all of these hold:
- the mark is present on the current `session.child`;
- the child is not closing;
- `admittedSendCount === baseline`;
- the idle window is not Never.

Otherwise it returns `max(markedAt, lastActivityAt, latest childWork settledAt)`.

**Window.** In `tickUnderSerialize`, after the owed-work reads, and only in the periodic tick (not in `release()`):
- when `quietSince` is non-null, the window is `min(idle window, 2 min)` and the clock is `quietSince`;
- otherwise the window and clock are main's.

**Cut.** The same guarded `stopAgent(..., { resting: true, onlyIf })` as §2.2(3), with `onlyIf` also requiring:
- the mark is still current;
- `now − quietSince ≥ min(live window, 2 min)`;
- `!heldSends().size`.

`'kept'` renews the clock and returns before `closeConversation`. An unproven exit throws, leaves `child.close`,
and retries on the next tick through main's route for a closing child.

**Never.** The mark is ignored, so the window is main's (never).

**Unviewed runs.** Main's release already stops them at release (window 0). The mark only matters when that
release was refused (viewed, busy, or starting).

**Quiet edges.**
- **Drop the mark (full window):** any admitted send (client, mail, automatic drain, compact).
- **Hold:** an active turn, `childWorkOpen`, an actionable prompt, a held send.
- **Renew:** rows, a settled child work at its `settledAt`, an answered prompt, cancel or interrupt rows, an
  option write, any keep.
- **Drop the mark through a new fence:** a restart from rewind or clear.

**Case matrix.** Entry tests drive `runtimeBotAutomationSessions(runtime).startConversation` on the real host, with
a fake Codex adapter, and release through the same instance. The chat is viewed unless noted.

| # | Case | Expect |
| --- | --- | --- |
| 1 | Quiet viewed run | Stops at 2 min, not before; next send restarts it once on the same handle |
| 2 | Never | Never stops |
| 3 | A send after the opening | Full window |
| 4 | Activity after release | Quiet counts from the last activity |
| 5 | Running turn; provider-held send | Holds |
| 6 | Provider output after the cut's last check, held as pending ingress | `kept` |
| 7 | Record provider `droid` | Ordinary window |
| 8 | Unproven exit | Retried next tick, completes |
| 9 | Unviewed | Main's release stops it at release |
| 10 | Agent other than the opening's (fence differs) | Not marked |
| 11 | Chat closed and reopened with no agent before a late release | Not marked |
| 12 | Background work settles with no row | 2 min restart from its `settledAt` |
| 13 (B5) | Host replaced between start and release | Token host ≠ current; no mark |
| 14 (B5) | Second admission between opening and release | Count > baseline; no mark |
| 15 (B5) | Duplicate release | Second call is a no-op; one stop |
| 16 (B5) | Same-host child replaced (new fence, no send) | Not marked |
| 17 (B5) | Replacement during start (opening re-dispatched to a new child) | Marks the child its submission's fence names, only if the count is still baseline |
| 18 | Run that never releases | No retained entry; heap check that no module map exists |

**Revert table.** Each revert must fail the named case.

| Revert | Fails |
| --- | --- |
| Opening fence proof ignored | 10, 16 |
| Baseline ignored (literal 0, or none) | 1 (literal 0), 14 (none) |
| Token host check ignored | 13 |
| Settlement clock ignored | 12 |
| Cut guard removed | 6 |
| Closing child sent through the guard | 8 |
| Allowlist off | 7 |
| Never ignored | 2 |
| Held hold removed | 5 |

## 3. State machine: a worker held with an open or retained Dispatch (B1)

| State | Facts | Worker axis (surfaces) | Process axis |
| --- | --- | --- | --- |
| LIVE | Lease `live`, child attached | live | live |
| RESTING | `restedAt` set; lease `released`; no child; held | live + `atRest` ("· Sleeping") | `exited` |
| WAKING | `restedAt` set; lease `reserved` or starting | live + `atRest` (still "· Sleeping") | `unverifiable` (as today's start) |
| WAKE_FAILED | `restedAt` set; the start failed (evidence rewritten), or a crash while reserved was adjudicated | live + `atRest` ("· Sleeping"); the failure is reported | `exited` or `unverifiable`, from the lease, as today |
| EXITED | Not held (tab retired, worker released), or no `restedAt` and dead | exited (as today) | `exited` |

Transitions:
- **RESTING → WAKING:** any admitted send (mail push, `send`, follow-up, human). The submission is queued
  durably.
- **WAKING → LIVE:** the new owner is proven live. `restedAt` is cleared in that transition, and the submission
  runs.
- **WAKING → WAKE_FAILED:** the start fails, or the process crashes while reserved.
  - The admitted submission settles with its failure row (main).
  - The coordinator gets the existing report through `chat-worker-error-escalation.ts`, as for any failed worker
    turn. The worker stays held and asleep. The next mail retries, and nothing re-sends by itself.
  - **One existing edge to EXITED/Dispatch-failed is kept on purpose** (`chat-worker-error-escalation.ts:173-224`):
    a worker that an *earlier* Orca run started, whose restart fails with `restartFailed`, while
    `chatWorkerRunLiveness` (lease-based, row 6) proves it exited. Its Dispatch fails once, because every mail would
    fail the same restart again. That edge reads the lease, not the marker, so it behaves exactly as on main.
- **WAKE_FAILED → WAKING:** the next admitted send.
- **RESTING / WAKE_FAILED → EXITED:** the tab is retired, or the worker is released (custody changes; release is
  orthogonal, SOL-5).
- **Quit while RESTING:** the record is unchanged, so it is still RESTING after restart, and restored mail wakes it
  (§2.1(f)).

## 4. Surfaces touched

| PR | Surface |
| --- | --- |
| 1 | Record `restedAt` (read and write), `release-surface` `rested`, live-proof clear; `child.close.resting`; settlement eligibility and `lastEndedChild.rested`; event-recovery spread |
| 1 | Observation, `processVerdict` and the 18 rows of §2.1(c) |
| 1 | `projectLiveness`, derived fields, next action, attention |
| 1 | Worker tray and Dock `atRest`; renderer suffix and tooltip (2 i18n keys) |
| 1 | worker-show, worker-read, worker-control JSON; federated observation `atRest` |
| 1 | Restored-mail exemption |
| 2 | Sweep hold split; guarded periodic cut with `'stopped' \| 'kept'`; eligibility |
| 3 | `startBotSession` return; `runAgent` token; `release(send)` and its four callers; `restRunAgent`, mark, window and cut |

## 5. Alternatives (D1's, plus three new ones)

1. **A marker in death evidence (D1).** Rejected (B1): reservation, failed start and adjudication all rewrite it.
2. **Reuse `sleptAt`.** Rejected:
   - it is the user's Sleep, and the chat UI renders it;
   - it is cleared on admission, which loses the rest on a failed wake.
3. **Clear `restedAt` on admission, and add a separate wake-failure flag.** Rejected: that is two facts where one
   fence-checked fact does.
4. **New wire verdict or Dock state.** Rejected, as in D1: strict enums on older clients.
5. **A fixed 1 h hold.** Rejected, as in D1.
6. **Close or release stuck workers.** Rejected: that loses custody.
7. **D5 as is.** Rejected (B5).
8. **One PR.** Rejected: it mixes a user-visible change with two non-UI reapers.

## 6. Tests

Each test fails first on main, or on its parent PR. Ids that D1 already had keep their numbers.

**PR 1:**
- **C1.** A worker with an open Dispatch rested through the real lifetime
  `stopAgent({ cause: 'evict', resting: true })`:
  - record `restedAt.ownerFence` = the old fence;
  - observation `resting`;
  - Fleet live + `atRest`, next action `none`;
  - derived fields per S7;
  - tray `working` + `atRest`;
  - Dock state from the row + `atRest`;
  - `inspectWorkerTerminal.status === 'exited'` with `atRest`.
- **C2.**
  - With the tab retired: `exited` everywhere, `closedChatWorkersForSession` reports it, and close settles.
  - While waking: close does not settle.
- **C3.** An unexpected exit, a user Stop, a user close, quit and a failed start never write `restedAt`.
- **C4 (SOL-5).**
  - Release of a resting structured worker takes `stopStructuredWorkerForRelease` and returns main's structured
    receipt. Asserted against main's receipt for an idle-stopped worker, not `closed_exited_terminal`.
  - Release needs no live process.
  - Direct close and workspace-sleep settlement are tested separately.
- **C5 (S1).** A remote observation `exited` + `atRest` + exact gives live + `atRest` at a new home. Without
  `atRest`: `exited`. A non-exact one gives `unverifiable`.
- **C6.** `withStructuredLiveness` upgrades `unverifiable` to live + `atRest`, and `connector-worker-activity` reads
  it as not exited.
- **C7 (B4):**
  - rest → journal-sink failure → exit: no marker;
  - kill delivered then a `failure`: no marker;
  - first lease write fails → retry from `lastEndedChild.rested`: marker written once.
- **C8 (B1):**
  - RESTING → reserve → start fails: still `resting`, the failure is reported, and the next mail retries;
  - crash while reserved → adjudicated: still `resting`;
  - live proof clears `restedAt`;
  - a stale clear with a lower fence is refused.
- **C9.** Worktree teardown counts a resting worker as settled, and a waking one as unsettled.
- **C10.** Earlier-run `restartFailed` still fails the Dispatch once (main's edge, lease-based).
- **C11.** Stop of a resting worker hides or closes its session, and returns main's receipt.
- **C12.**
  - worker-control show/read: `live` + `atRest`;
  - worker-read: `running`;
  - reference agents: `live`.
- **C13.** Grep test pinning the caller list in §2.1(c).
- **W1.** Mail to `dispatch:<id>` and to the worker handle of a resting worker: one cold attach on the same handle
  chain, one submission, presence `working`, observation `live`, `restedAt` cleared.
- **W2.** A new task to a resting worker with its tab open is delivered `follow_up` and starts the agent.
- **W4 (B6).**
  - After a simulated restart, restored mail wakes a rested held worker whose Dispatch is open, and also one whose
    Dispatch completed but is retained.
  - It does not wake a released one, a retired one, an other-host one, a never-rested one, or one whose lease fence
    moved since the rest.

**PR 2:**
- **S1.** Rest at `2 × window` and not at `2 × window − ε`. On main it holds forever.
- **S2.** The kind-(1) holds hold and touch.
- **S3.**
  - Never holds forever.
  - A 4 h window holds 8 h.
- **S4.** These are held and never rested:
  - a `starting` Dispatch;
  - a record with no provider handle;
  - an `acp`, `pi` or `omp` provider;
  - a remote-owned Dispatch.
- **S5.** `release`, `release(anyway)` and workspace sleep are unchanged with an open Dispatch.
- **S6 (B3).**
  - Ingress queued after the last awaited read and before `child.close` is assigned → `kept`, with no
    `closeConversation`.
  - A committed row in that gap → `kept`.
  - A new send admitted during the provider stop → it waits on serialization, then exactly one new attach, with the
    submission not lost.
  - A settings change to Never during `confirmIdle` → `kept`.
- **W3.** A resting `start_unknown` worker: direct mail cold-starts it, and the turn confirms the start
  (`observeWorkerWorking`: `start_unknown → ready`, `pending → dispatched`). If W3 cannot pass,
  `start_unknown` stays held.

**PR 3:** cases 1-18 and the revert table in §2.3.

**This design is disproved by any of:**
- a provider whose cold resume loses the conversation for a resting worker (W1 per allowlisted provider);
- a classifier outside C13's list;
- a release path that writes the marker without `lastEndedChild.rested`.

## 7. Risks

- **Cold-start latency** on the first reply after a rest. This is the trade the audit asks for.
- **Wake bursts on broadcast.** These are bounded: a woken idle worker rests again after the hold.
- **A missed release site** reads as today's `exited`. This fails safe; C3 and C7 cover the known sites.
- **Version skew:**
  - Older clients ignore `atRest`.
  - An older home shows `exited` for remote rests that already happen today. PR 2 adds none.
  - A downgrade keeps or drops the passthrough `restedAt`. If it drops it, readings fall back to today's.
- **Visible copy** needs Jinjing's go-ahead.
- **Host load** (N4): implementation runs and full gates wait until the load is below 25.

## 8. Migration and PR plan

**Migration.** None. `restedAt` is a new optional passthrough record field, written only by new rests. No existing
record is rewritten, and no schema, table or setting changes.

**PRs.**
1. **Contract** (about 700-900 lines with tests). User-visible, so it needs Jinjing's go-ahead.
2. **Stuck-Dispatch rest** (about 300 lines). Non-UI.
3. **Finished-run rest** (about 600 lines). Non-UI. It depends on PR 1 for the `rested` marker and on PR 2 for the
   guarded cut.

**Performance (code reasoning).**
- One record-field read per worker observation.
- The rest write is folded into an existing release transition.
- The sweep drops the per-tick touch for Dispatch-only holds, and adds a snapshot of four in-memory reads per cut
  attempt.
- PR 3 adds one journal point read per eligible release, and removes the module map.
- No new timer, scan, query shape or index.

## 9. Comparable products (private; public text says only "Checked against how comparable products handle this")

| Product | Behavior | Takeaway |
| --- | --- | --- |
| Devin | Idle sessions are *suspended* with the reason `inactivity`, not ended. A message resumes them, and PR comments or failing lint wake them. Sources: [Sept '24 update](https://cognition.ai/blog/sept-24-product-update), [messages API](https://docs.devin.ai/api-reference/v3/sessions/post-organizations-sessions-messages.md). | **Borrow:** a distinct sleeping state that wakes on a message. |
| GitHub Copilot coding agent | One session per task or comment. A comment starts a new session that remembers the PR's context. Sources: [review Copilot PRs](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/review-copilot-prs), [context changelog](https://github.blog/changelog/2025-09-30-copilot-coding-agent-remembers-context-within-the-same-pull-request/). | **Borrow** for bot runs: end at run end, resume on the next message. |
| Cursor cloud agents | User reports: idle agents resume on a message, but wake after background completion sometimes fails. Source: [forum](https://forum.cursor.com/t/parent-agent-goes-idle-for-hours-after-background-subagents-finish-completion-does-not-resume-the-chat/172421.md). Unverified. | **Differ:** prove the wake (W1-W4), and never rest while background work runs. |
| Labels (UX-D1 note) | Devin says "suspended (inactivity)". Slack says "snoozed". Idle-presence dots carry no label. None puts the wake condition in the label. | The wake condition goes in the tooltip. |

## 10. D1 finding dispositions

| Finding | Disposition |
| --- | --- |
| B1 | Marker moved to record `restedAt`, with fence-checked clear on live proof (§2.1(a)). WAKING and WAKE_FAILED are in §3. Tests C8 and C10. |
| B2 | 18-row consumer audit, with tests and the C13 pin (§2.1(c)). |
| B3 | Guarded periodic cut with `'stopped' \| 'kept'`, synchronous facts listed (§2.2(3)). Tests S6. |
| B4 | Eligibility decided at settlement, precedence, rewrite drops `resting`, carried in `lastEndedChild` (§2.1(b)). Tests C7. |
| B5 | Algorithm, token, baseline (`admittedAfter` ≥ 1), host from the start path, ordering, invalidation, 18 cases and the revert table inlined (§2.3). |
| B6 | Exemption keyed on held resting custody plus fence and host, independent of Dispatch status (§2.1(f)). Tests W4. |
| S1 | Federation corrected: `atRest` on the process observation; PR 2 excludes remote-owned Dispatches (§2.1(d), §2.2(4)). Test C5. |
| S2 | When `rested` is written; paths with no `lastEndedChild` never write it (§2.1(b)). |
| S3 | Coverage stated; held predicate shared with mail routing (§2.1(b), (c)). |
| S4 | PR 2 allowlist `codex`, `claude`; others stay held, with a follow-up item (§2.2(4)). |
| S5 | Rationale and bounds (§2.1(f)). |
| S6 | Call sites and host binding (§2.3). |
| S7 | Derived-field rules (§2.1(d)). |
| SOL-5 | Release is a custody outcome; C4 asserts main's structured receipt; direct close and workspace sleep are tested separately. |
| N1 | Vocabulary (§2.1(e)). |
| N2 | Clock source and hold length (§2.2(2)). |
| N3 | Failure-mode tests C7, C8, S6. |
| N4 | Migration (§8) and scope (Path rule notes in §2.1(a) and §2.2(3), (4)). |
| UX-D1 | Folded into §2.1(e). |
