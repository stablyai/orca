# Resting workers, then stop agents held by stuck dispatches and finished bot runs — design D1

Eng - Perf item 3415. Private design record (not PR text).

- Base: stablyai/orca `origin/main` 6b1feccfbbee (fetched 2026-12-05).
- Guides: devex `bots/engineering.md` (updated 2026-11-12, routing note 2026-12-05) and `bots/company_guide.md`
  ("Working on your own", "Prompt injection", "Comparable products first"), as read on 2026-12-05.
- Prior work read, not modified: proteus-12 `.artifacts/bot-idle-reap/DESIGN-D1..D5.md` and its uncommitted
  prototype (item 3404, D5 verdict REVISE).
- Host load was 87-97 (1-minute average) throughout. Per the brief, no builds, test suites or rebases were run.
  Everything below comes from reading the source.

## 1. Root cause

There are three separate defects. They share one missing idea: a worker whose agent process was stopped on
purpose, but whose worker, Dispatch and conversation are all still there.

**R1. A deliberate rest reads as death.** Every stop of a chat's agent releases the session lease with
`deathEvidence`:
- `releaseExitedStructuredAgentSessionOwner` → `releaseAgentSessionOwnerAfterSurfaceClose`
  (`agent-session-surface-release-transition.ts:37-58`).
- This covers the idle sweep's `stopAgent(id, { cause: 'evict', resting: true })`
  (`structured-agent-session-conversation-lifetime.ts:198`).
- It also covers the outgrown-launch retirement (`structured-agent-session-host-delivery.ts:133`), which
  already rests chat workers that have open Dispatches (#57205).
- Rewind and provider switch take the same path.

The lease does not record why the agent ended. `observeStructuredSession`
(`structured-worker-authority.ts:267-296`) answers `exited` for any `released` lease with death evidence. That
answer reaches these places:
- `createSessionWorkerLivenessReader` (`session-worker-liveness.ts:150`) → `FleetSessionObservation 'exited'`
  → `projectLiveness` (`orchestration-fleet-worker-projection.ts:86`). The resulting verdict
  `exited/execution_host` drives:
  - the next action `recover` (`orchestration-fleet-next-action.ts:49-68`);
  - the worker tray state `stopped` (`session-worker-state.ts:27`);
  - the Dock state `unexpected`, shown as "Stopped unexpectedly" (`worker-dock-activity.ts:222`);
  - the Crew attention projection.
- `inspectSessionWorker` → worker-show (`session-worker-observation.ts:57-60`).
- The worker-read terminal status (`structured-worker-terminal-read.ts:60`).

So a worker that is only resting is shown as "exited, recover". This already happens on main today, for every
open-Dispatch worker the outgrown retirement rests.

**R2. A stuck Dispatch holds the agent forever.** `structuredWorkerOwesWork`
(`structured-worker-custody.ts:128-144`) is true for any `pending`/`dispatched` row on the incarnation. The
idle sweep reads it through `hasOpenDispatch` inside `owesWork` (`idle-sweep.ts:241-252`), and then *touches* the
session every tick (`:199`). The quiet clock therefore never ages, and the agent is never stopped.

The common stuck shapes are:
- a worker that ended its turn without `worker_done`;
- a worker parked on an `ask` whose coordinator is gone;
- a start left `start_unknown`.

R2 could not be fixed while R1 existed. Stopping such a worker would make every surface call it dead, as the
review of the earlier attempt found.

**R3. A finished background bot run keeps its agent while viewed.**
- `runtimeBotAutomationSessions.release` calls `releaseIdleSession`, which uses window 0 only when nobody views
  the chat (`idle-sweep.ts:121-130`). A viewed run's agent waits out the full 30-minute window.
- The proteus-12 D5 prototype fixed this. Its two open findings were:
  - proving that the run's opening reached the run's own agent, bound to the host that started it;
  - a bounded lifetime for the remembered opening (a module-level `openings` map that only `release` clears).

## 2. Design: one contract and two users of it

### 2.1 Contract (PR 1): rested is a first-class state

**(a) Durable marker.**
- `AgentSessionDeathEvidence` gains `rested?: true`
  (`agent-session-death-evidence.ts`, validated in `isAgentSessionDeathEvidence` like `resumeByMail`).
- It is written only when the child's close was a deliberate rest: `child.close.resting === true`.
- The `resting` flag moves from the stop ending (`structured-agent-session-host-stop-event.ts:23`) onto
  `child.close` (`host-lifetime.ts:95`).
- It is passed through `endExitedStructuredAgentSessionChildUnderSerialize` → `releaseExitedStructuredAgentSessionOwner`
  → `releaseStoredAgentSessionOwnerAfterExit` → `releaseAgentSessionOwnerAfterSurfaceClose`.
- Every other lease-release site that can end a resting close gets the same treatment:
  - the `child-close.ts` path;
  - the `structured-agent-session-event-recovery.ts` close rewrite;
  - the dead-generation settlement.

  The implementation lists them with a grep test.
- Unexpected exits, user Stop/close, quit/update, and failed starts never set it.

**(b) Observation.**
- `StructuredWorkerObservation.status` becomes `'live' | 'resting' | 'exited' | 'unverifiable'`.
- `observeStructuredSession` returns `resting` when all of these hold:
  - the lease is `released`;
  - `deathEvidence.rested === true`;
  - the session's tab is not retired (`structuredSessionTabRetired`).

  A closed (retired) chat is `exited` exactly as today.
- A new helper `structuredSessionProcessGone(o) = o.status === 'exited' || o.status === 'resting'` names the
  *process* axis.

**(c) Two axes, audited per consumer.** Every caller of `observeStructuredSession` and `observeStructuredWorker`
is listed here. Process-axis callers keep exit proof. Worker-axis callers show the rest.

| Consumer | Question it asks | Resting reads as |
| --- | --- | --- |
| `structuredSessionCloseSettled` (`structured-worker-authority.ts:239`) | Is the process gone? | Gone, settled (unchanged) |
| `closeStructuredAgentSessionChild` reason (`structured-agent-session-close.ts:117`) | Reason text | No reason, as for `exited` |
| Worktree teardown (`structured-session-worktree-teardown.ts:101,184`) | Live process to stop? | Not live; settled |
| `inspectTerminalProcessIncarnationLiveness` (`terminal-resize-listeners.ts:79`), the release runtime | Process liveness for release | `exited` (exit proof kept) |
| `inspectWorkerTerminal` / `inspectSessionWorker` (`worker-observation.ts:42`; release completion `:247,281`, worker stop, follow-up) | "status remains the process verdict" (its documented contract) | `status: 'exited'` plus new `atRest: true`, next to the existing `addressable` |
| `closedChatWorkersForSession` (`chat-assignee.ts:119`) | A hidden chat's process gone? | Gone; a retired tab is `exited` anyway |
| `createSessionWorkerLivenessReader` (`session-worker-liveness.ts:150`), used by Fleet, the worker tray, Dock and Crew | Is the worker alive, or does it need recovery? | New `FleetSessionObservation { status: 'resting' }` |
| worker-read status (`structured-worker-terminal-read.ts:60`) | Terminal state shown to the coordinator | `running` (addressable; mail restarts it), matching "idle chats remain live" for chat assignees (`chat-assignee.ts:34`) |
| `runtime-reference-agents.ts:102` | Workspace references, liveness column | `live` (a resting chat still references the workspace) |
| Federated fleet observation (remote host → home) | Remote worker liveness | A new home reads `resting`. An older home maps an unknown status to `unverifiable`, never `exited` (`federated-fleet-snapshot.ts:256-261`) |

**(d) Projection.**
- `FleetSessionObservation` adds `{ status: 'resting'; activity?: FleetAgentStatusEvidence }`, where `activity`
  is the last kept status row. `projectLiveness` switches on it exhaustively.
- It maps to `{ verdict: 'live', source: 'execution_host', observedAt, atRest: true }`. This is a new optional
  field on the `live` arm.

Why `live` plus `atRest` rather than a new top-level verdict:
- `FleetLiveness` and the Dock state cross versions: paired servers, the web client and older renderers.
- `WorkerDockState` is a strict `z.enum` (`worker-dock.ts:24-38`). An unknown state rejects the whole entry on an
  older client.
- The worker tray's `liveness` is documented as `'live' | 'unverifiable' | 'exited'`.
- A resting worker *is* alive in the orchestration sense: held, addressable, and woken by mail.
- The additive `atRest` field is absent from older hosts. Older readers then see exactly the pre-change "live,
  idle" picture. That is still correct, and is far better than "exited".

The resulting surfaces:

| Surface | Today, for a rested worker with an open Dispatch | After |
| --- | --- | --- |
| Fleet next action | `recover` (send "Continue the interrupted task" or worker-read) | `none` when ready. Mail or a new task wakes it. Pending input or approval still gives `inspect`. |
| Fleet attention | `interrupted` when `canResume` | Not interrupted |
| Worker tray (`session-worker-state.ts`) | `stopped` | `working` (the Dispatch is open), plus `atRest: true` on `OrchestrationSessionWorker` (optional, absent from older hosts) |
| Dock (`worker-dock-activity.ts:222`) | `unexpected`, "Stopped unexpectedly" | The state its last kept status row gives (`coordinator`, "Waiting on coordinator", or `idle`, "Idle"); `idle` when there is no row. Plus `atRest: true` on the entry (optional; the strip-unknown object schema means older clients ignore it). |
| Crew | Exited attention | Live, no attention |
| worker-show JSON | `exited` | `liveness.verdict: 'live'`, `atRest: true`; `inspectWorkerTerminal.status` stays `exited`, with `atRest` |
| `canResume` guidance (`session-worker-liveness.ts:152-172`) | Only for `resumeByMail` crashes | Unchanged; a rest is not a crash |

**(e) Visible copy (needs UX Designer and Jinjing).**
- With (d) alone, a resting worker shows the label it showed before its agent stopped, e.g. "Waiting on
  coordinator". "Stopped unexpectedly" no longer appears.
- The proposal is to add one quiet hint wherever `atRest` is set: the Dock row and the worker tray.
- Suggested wording reuses the product's existing vocabulary: "Sleeping · wakes on mail". Today's strings
  include "Hide sleeping workers" and "Sleeping · wakes when used".
- Final text, placement and whether to show it at all are UX decisions. This is the only visible-text change in
  the stack.

**(f) Wake.** On main, mail and new tasks already start an agent at rest:
- "Mail reaches agents at rest and starts them" (`structured-worker-authority.ts:1-2`).
- `sendAgentTurn` → host send → cold attach resumes the provider handle.
- A structured follow-up on an open tab is delivered in place (`worker-follow-up-choice.ts:99-107`).

PR 1 adds no new wake path. It adds the tests that prove it (§6). The restored-mail guard is the one change, and it
is in PR 2.

### 2.2 Stuck-Dispatch rest (PR 2)

`owesWork` is split in the idle sweep only. `workspace-sleep`, `provider-switch`, `chat-delete` and
`deleted-workspace-chats` keep `hasOpenDispatch` as it is.

1. **Unchanged holds.** These renew and touch the clock as on main:
   - `queuedOrDelivering`;
   - `activeTurn`;
   - `childWorkOpen`;
   - `providerHoldsDispatch`;
   - `actionablePrompt`.
2. **The new dispatch hold.** An open Dispatch holds the agent *without touching the clock* while
   `now − lastActivityAt < dispatchHoldMs`. Once that age is past, it no longer holds, and the ordinary window
   check that follows stops the agent through main's path:
   - `confirmIdle`;
   - `stopAgent({ cause: 'evict', resting: true })`, which writes `rested`;
   - `closeConversation`.

   Not touching is what lets the quiet age. Holds 1 still touch, so background work and the lead's post-child
   wake-up keep main's full window.
3. **Hold length.** `dispatchHoldMs = 2 × idle window`:
   - default 30 min → 60 min;
   - 15 → 30 min;
   - 1440 → 48 h;
   - Never → never.

   Justification:
   - The user's idle setting already expresses how long they will pay for a quiet agent.
   - A Dispatch earns double, because a coordinator answer, or a human answering an `ask`, plausibly arrives after
     one window. At the default that is "about 1 h", as the brief asked.
   - A fixed 1 h would undercut a user who chose 4 h, and would overrun one who chose 15 min.
4. **`release(..., anyway)` and `release()` are unchanged.** The open Dispatch still holds fully there, so account
   switching and the bot release are not affected.
5. **Eligibility guards.** The stop is allowed only when all of these hold:
   - The record's `providerHandleChain` is non-empty. A conversation with no provider handle cannot resume
     itself, and stays held as today.
   - The Dispatch's worker state is not `starting`. Its start owns it, as `startTimed` already says.
   - `start_unknown` is eligible only behind the F5 wake proof in §6, case W3.
6. **Restored-mail guard.** `restoredMailNeedsRunningAgent` (`restored-mail-admission.ts`) refuses to start an agent
   for mail restored across a restart. A session whose lease is `rested`, with an open Dispatch, is exempt. Its
   mail would have woken it before the quit, so it is waking now that is owed. The number of wakes is bounded by
   the rested workers that hold unread restored mail.

**Clock.** `lastActivityAt` is in memory and renewed by journal activity
(`structured-agent-session-queued-wiring.ts:188`, `conversations.ts:74`). After an Orca restart it starts at the
conversation's open. The worst case is therefore one extra hold window after a restart. No new store is added.

### 2.3 Finished bot run rest (PR 3, re-anchored D5)

D5's mechanics are kept as reviewed:
- the quiet clock (J2);
- the guarded cut through `onlyIf`, with its explicit outcome (J3);
- the Codex-only allowlist (J4);
- no childless marks (J5);
- main's release untouched (J6).

The window is `min(idle window, 2 min)` and is never applied under Never. The two open findings close as follows.

**F-binding: the run's agent is a first-class identity, bound to its host.**
- `startConversation` returns, inside its existing `BotRunSend`, a `runAgent` token:
  `{ sessionId, opening: clientMessageId, host: hostInstanceId }`.
  - `hostInstanceId` is a per-instance id minted in the `StructuredAgentSessionHost` constructor.
  - It is captured from the host that `startBotSession` used, after it resolves.
- `release` takes that token instead of a bare session id. The deferred prune already stores a closure, so it
  stores the token.
- `host.restRunAgent(token)` refuses (it is a no-op) unless `token.host === this.instanceId`. A replaced or
  restarted host can never accelerate the stop.
- Inside the host, D5's fence proof marks only the agent the opening went to:
  - `journal.reads.submission(opening).fence === child.fence`;
  - the generation matches;
  - `admittedSendCount === 0`;
  - re-checked after the read.

**F-lifetime: nothing is remembered outside the run.**
- The module-level `openings` map is deleted. The token lives in the run's own state, which already exists for
  exactly the run's lifetime.
- The mark lives on the *child* object (`child.runAgent`), not on the session. It dies:
  - when the child ends (rest, exit, replacement);
  - when any admitted send drops it (`admittedSendCount` check).
- There is no map, no prune and no upper-bound question. A run that never releases leaves nothing behind.

**Contract use.** The cut is `stopAgent({ cause: 'evict', resting: true, onlyIf })`, so the lease is `rested`. A bot
chat is not an orchestration worker, so no orchestration surface changes. The rested lease still lets later
features tell rest from death.

## 3. State machine (orchestration worker with an open Dispatch)

```
            send/mail/new task (cold attach, resume)
   ┌──────────────────────────────────────────────────────┐
   ▼                                                      │
 LIVE ──turn ends──► LIVE·IDLE ──hold lapses (§2.2) / outgrown / switch──► RESTING
  │                     │   (lease released, deathEvidence.rested, tab listed)   │
  │                     │                                                        │
  │ unexpected exit     │ user closes tab / Stop worker / release                │ tab closed / worker-release
  ▼                     ▼                                                        ▼
 EXITED (resumeByMail canResume)        EXITED / settled                    EXITED / settled
```

- RESTING → LIVE: any admitted send (mail push, `orchestration send`, follow-up task, human message) attaches a
  new child at a new fence. The lease goes `live`, and the observation returns `live`.
- RESTING → EXITED: the tab is retired (the user closes the chat), or the worker is released. The existing
  close and release paths run. Their process-exit proof is satisfied by the rested evidence.
- Quit/update while RESTING: the lease is unchanged (no child), so the worker is still RESTING after restart.
- Quit while LIVE: as on main (`runtimeEnd`, restart-resume).

## 4. Every surface touched

| PR | Surface |
| --- | --- |
| 1 | Death evidence type and validator; `child.close.resting`; every lease-release site that can end a resting close |
| 1 | `observeStructuredSession` + `structuredSessionProcessGone`; the consumers in §2.1(c) |
| 1 | `FleetSessionObservation`, `FleetLiveness.live.atRest`; `projectLiveness`, next action, attention |
| 1 | Worker tray `OrchestrationSessionWorker.atRest`; `sessionWorkerState` |
| 1 | Dock activity and entry `atRest`; renderer hint (UX) |
| 1 | Crew, via the same reader; worker-show and worker-read |
| 1 | Federated observation status |
| 2 | Idle sweep hold split; restored-mail guard exemption |
| 3 | `bot-automation-sessions` token; host `instanceId`; `restRunAgent`; finished-run module (D5 prototype, re-anchored) |

## 5. Alternatives

1. **A new top-level `FleetLiveness` verdict `resting`, and a Dock state `resting`.**
   - It is the most explicit option.
   - It breaks the strict Dock enum and the exhaustive switches on older paired clients and web.
   - It needs a capability gate on every wire.
   - Rejected for the wire. It is kept internally as `StructuredWorkerObservation 'resting'` and
     `FleetSessionObservation 'resting'`, where exhaustiveness is enforced at compile time.
2. **Keep the observation `exited`, and add `rested` only on the exited arm.**
   - It is a smaller diff.
   - It hides the state from the compiler. The reviewer's complaint ("`observeStructuredSession` reports it
     exited") would stand.
   - Rejected.
3. **Derive the rest from orchestration state (open Dispatch plus no process) instead of a durable marker.**
   - It cannot tell a rest from a crash, a user Stop, or a quit. Crashes already carry `resumeByMail`.
   - Rejected.
4. **Fixed 1 h dispatch hold.** Rejected in §2.2(3).
5. **Rest stuck workers by closing the conversation, or by releasing the worker.**
   - This loses custody and mail.
   - Rejected. The brief requires the worker, Dispatch and conversation to stay.
6. **D5 as is for bots.** Its two open findings stand. Replaced by §2.3.
7. **One PR.** It mixes a user-visible contract (it needs Jinjing's go-ahead) with two non-UI reapers.
   - Rejected for the stacked plan in §8.

## 6. What would disprove it, and the tests

Each test is written to fail on main (or on the parent PR) first.

**Contract (PR 1):**
- **C1.** A worker with an open Dispatch, whose agent is stopped through the real lifetime
  `stopAgent({ cause: 'evict', resting: true })`:
  - `observeStructuredSession` returns `resting`;
  - Fleet: `live` with `atRest`, next action `none`;
  - worker tray: `working`;
  - Dock: not `unexpected`;
  - worker-show: `inspectWorkerTerminal.status === 'exited'` with `atRest`.

  On main this reads `exited`/`recover`/`stopped`/`unexpected`.
- **C2.** The same record with its tab retired reads `exited` everywhere, and `closedChatWorkersForSession`
  reports it.
- **C3.** An unexpected exit (`cause: 'exit'`) and a user Stop never write `rested`; their readings are unchanged.
- **C4.** Worker release of a resting worker settles with exit proof (`closed_exited_terminal`), and needs no
  live process.
- **C5.** Federated: a newer remote's `resting` reads as live with `atRest` at a new home. At an old-home
  projection it reads `unverifiable`, never `exited`.
- **C6.** The record validator accepts `rested: true` and rejects `rested: false` or `rested: 'x'`. A record
  without the field reads as today.
- **W1 (wake, dispatched).** Mail to `dispatch:<id>` and to the worker handle of a resting worker:
  - exactly one cold attach on the same provider handle chain;
  - one committed submission;
  - worker presence goes `working`;
  - the observation goes `live`.
- **W2 (new task).** A follow-up to a resting worker with its tab open is delivered `follow_up` in place, and
  starts the agent.

**Reaper (PR 2):**
- **S1.** An open Dispatch with no activity for `2 × window` rests. At `2 × window − ε` it is held. On main it is
  held forever.
- **S2.** These hold, and touch the clock:
  - an active turn;
  - a queued message;
  - an actionable prompt;
  - `childWorkOpen`;
  - `providerHoldsDispatch`.
- **S3.** Never holds forever. A 4 h window holds 8 h.
- **S4.** A `starting` Dispatch is never rested. A record with no provider handle is never rested.
- **S5.** `release(anyway)` and the workspace-sleep paths are unchanged with an open Dispatch.
- **W3 (F5, pending).** A resting worker whose Dispatch is `pending`/`start_unknown`:
  - direct mail to its handle cold-starts it;
  - the turn confirms the start (`start_unknown → ready`, `pending → dispatched`, via `observeWorkerWorking`).

  If W3 cannot be made to pass, `start_unknown` stays held and only `dispatched` is eligible.
- **W4.** After a simulated restart, restored mail to a `rested` worker that has an open Dispatch starts it. It
  still does not start a non-rested session.

**Bot run (PR 3):** D5 cases 1-12 and its revert table, plus:
- **B1.** A token from another host instance (host replaced between start and release) marks nothing.
- **B2.** A run that never releases leaves no entry anywhere. A memory assertion checks that the `openings` map
  is gone.
- **B3.** The mark lives on the child: after a child rest and a new send, the new child is not marked.

**This design is disproved if any of these happens:**
- A provider's cold resume does not restore the conversation for a resting worker. W1 per provider would show
  this. Guarded by the provider-handle requirement; any provider that fails is excluded with a per-adapter
  veto.
- Some consumer treats `exited` as worker death without passing through the audited readers. Mitigated by a grep
  test pinning the consumer list in §2.1(c).
- Coordinators broadcast so often that waking rested workers costs more than keeping them. Not measured here; see
  Risks.

## 7. Risks

- **Cold-start latency on wake:** a few seconds for the first reply after a rest. It is bounded by the window;
  this is the trade the audit asks for.
- **Wake bursts:** a coordinator broadcast wakes every rested worker. The same is true of terminals today. There
  is no amplification loop, because a woken worker that does nothing rests again after the window.
- **Missed release sites:** a lease-release path that never writes `rested` makes that rest read `exited`, which is
  today's behavior. This fails safe, and is caught by C1 per stop path.
- **Version skew:**
  - Older readers see `live` without `atRest`, or (federated) `unverifiable`. Never a false `exited`.
  - A downgrade ignores the `rested` key: the validator does not reject unknown keys, and an older writer may drop
    it on rewrite. The worker then reads `exited` as before.
- **Visible text:** this needs the UX Designer's review and Jinjing's go-ahead before PR 1 merges.

## 8. Migration and PR plan

**Migration.** There is no data migration. `rested` is an optional additive key. Existing records lack it and keep
today's readings. No schema version, table or setting changes.

**Stacked PRs:**
1. **Contract** (≈500-700 lines with tests):
   - visible hint behind the UX decision;
   - needs Jinjing's go-ahead (it is user-visible).
   - It also fixes today's mislabel of outgrown-retired workers.
2. **Stuck-Dispatch rest** (≈250 lines). Non-UI. Merges directly after its gates, once PR 1 lands.
3. **Finished bot run rest** (≈500 lines; the D5 prototype re-anchored). Non-UI. Merges directly after its gates;
   it depends on PR 1 only for the `rested` marker.

**Performance (code reasoning):**
- The contract adds one field read per observation.
- The reaper removes a per-tick `touch` for dispatch-only holds, and adds one subtraction.
- PR 3 is as D5 (one point read per eligible release), minus the map.
- No new timer, scan, query shape or index.
- Effect: fewer live agents in bot and orchestration workloads (audit L1). Unmeasured.

## 9. Comparable products (private; public text says only "Checked against how comparable products handle this")

| Product | How it handles an idle agent | Takeaway |
| --- | --- | --- |
| Devin | Idle sessions are *suspended*, with reason `inactivity`, instead of ending. Any message to the session resumes it; PR comments and failing lint wake it too. Sources: [Sept '24 update](https://cognition.ai/blog/sept-24-product-update), [sessions messages API](https://docs.devin.ai/api-reference/v3/sessions/post-organizations-sessions-messages.md). | **Borrow:** a distinct sleeping state, separate from ended, that wakes on a message. This matches "resting, not exited", plus wake on mail. |
| GitHub Copilot coding agent | Each task or comment runs its own session. A comment on its PR starts a new session, which remembers the PR's context. Sources: [review Copilot PRs](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/review-copilot-prs), [context changelog](https://github.blog/changelog/2025-09-30-copilot-coding-agent-remembers-context-within-the-same-pull-request/). | **Borrow** for bot runs: end the agent at run end, and let the next message resume it. |
| Cursor background/cloud agents | Users report that idle agents sleep and resume on a new message, but that wake after background completion sometimes fails, and that VMs can be lost. Source: [forum reports](https://forum.cursor.com/t/parent-agent-goes-idle-for-hours-after-background-subagents-finish-completion-does-not-resume-the-chat/172421.md). Unverified user reports. | **Differ:** prove the wake (W1-W4) and keep durable state local; never rest while background work runs (`childWorkOpen`). |
| Multica, Paperclip (from D5) | Stop per task, or spawn per heartbeat. Batch-shaped; not verified here. | No claim. |
