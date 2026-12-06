import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { agentBackgroundWait } from '../../../../../shared/agent-status/lifecycle/agent-background-wait'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { heldTurnFinished } from './chat-worker-background-wake'
import {
  recordedBackgroundWait,
  type RecordedBackgroundWait
} from './chat-worker-background-fallback'
import { rowsShowWait } from './worker-background-wait-rows'
import { QuietWaitCustody } from './quiet-wait-custody'
import {
  QUIET_WAIT_NOTICE_AFTER_MS,
  QUIET_WAIT_REPORT_COVERS_MS,
  noticeStillOwed,
  sendQuietWaitNotice,
  settleRestoredWait,
  storedRest,
  type QuietWaitNotice,
  type QuietWaitOutcome
} from './worker-quiet-wait-notice'
import {
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

// A send that did not store is tried again soon; a hold (check --wait, helpers, an unaccepted start)
// and later failures are looked at again on this cadence while the wait lasts.
const RETRY_MS = 60_000
const RECHECK_MS = 5 * 60_000
// After a restart a chat's row, a kept agent's replay and the restart offers land within this.
const RESTORED_SETTLE_MS = 30_000

type WaitingWorker = { db: OrchestrationDb; target: WorkerTurnStopDispatch; from: string }
type Notice = Omit<QuietWaitNotice, 'restartedWait'>

type Entry = {
  since: number
  /** `live` while Orca records the pane waiting; `restored` when a restart found a chat whose wait
   *  its row does not show. A restored wait's stored rest is kept as its owner until it is decided.
   *  `early` for a chat's notice armed before the restart sweep settled: admitted as a restored one,
   *  its stored rest is kept for the sweep, which arms the rest of its wait. */
  mode: 'live' | 'restored' | 'early'
  chat: boolean
  notices: Map<string, Notice>
  cancel: () => void
  retried: boolean
  /** Due before the restart offers were classified: fires when they are. */
  awaitsCustody?: true
}

export type QuietWaitReportsDeps = WorkerTurnStopReportDeps & {
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
}

export type QuietWaitPanes = {
  /** Whether Orca still records the pane waiting from this turn end. */
  recordsWait: (paneKey: string, since: number) => boolean
  /** The Dispatches the pane's worker runs now, as its row and terminal resolve. */
  workersOf: (paneKey: string, row: AgentStatusIpcPayload | null) => readonly WaitingWorker[]
  /** Arms a recorded wait's notice from its stored rest, as a restart does. */
  arm: (db: OrchestrationDb, dispatchId: string) => void
}

/** A wait is noticed once, first free to go when `quietWaitDue` says: 15 to 30 minutes after its
 *  turn ended. Each delay past that is bounded only where its code bounds it:
 *  - a failed last-report read, and a pane that resolves to no worker: until 30 minutes after the
 *    turn end (`readLastReport`, `fire`);
 *  - after a restart, the sweep's custody: until it settles, or 10 minutes after startup
 *    (`QuietWaitCustody`), then the 30-second settle of a restored wait;
 *  - a hold or a failed send: no bound; rechecked every 5 minutes while the wait stands, and at
 *    30 minutes after the turn end when met before it.
 *  The notice is its own message: the wait's rest, its fallback wake and the turn's later stop keep
 *  their own paths. One unref'd timer per waiting pane. Its durable owner is the wait's stored rest,
 *  which every restart re-arms it from; this process holds the timer only. */
export class QuietWaitReports {
  private readonly entries = new Map<string, Entry>()
  /** Chats a restart left to a person's decision on their offer, by the turn end they waited from. */
  private readonly personDecides = new Map<string, number>()
  /** The restart sweep's hold on notices (`QuietWaitCustody`). */
  readonly custody: QuietWaitCustody

  constructor(
    private readonly deps: QuietWaitReportsDeps,
    private readonly panes: QuietWaitPanes
  ) {
    this.custody = new QuietWaitCustody({
      getDb: () => this.deps.getDb(),
      setTimer: (run, delayMs) => this.deps.setTimer(run, delayMs),
      armWait: (db, dispatchId) => this.panes.arm(db, dispatchId),
      armNotice: (db, dispatchId) => this.armNotice(db, dispatchId),
      leaveToPerson: (dispatchId, since) => this.leaveToPerson(dispatchId, since),
      release: (free) => {
        for (const [paneKey, entry] of this.entries) {
          if (entry.awaitsCustody && free(entry.notices.keys())) {
            delete entry.awaitsCustody
            entry.cancel()
            this.schedule(paneKey, entry, 0)
          }
        }
      }
    })
  }

  /** A live sighting of the pane's wait: its workers' notices are prepared now, at the turn end. */
  watch(
    paneKey: string,
    row: AgentStatusIpcPayload | null,
    wait: { since: number; commands: string[] },
    workers: readonly WaitingWorker[]
  ): void {
    if (workers.length === 0) {
      return
    }
    const entry = this.entryFor(paneKey, wait.since, 'live', row?.structuredHost !== undefined)
    for (const worker of workers) {
      const dispatchId = workerTurnStopDispatchId(worker.target)
      const decided = this.personDecides.get(dispatchId)
      if (decided !== undefined && decided !== wait.since) {
        this.personDecides.delete(dispatchId)
      }
      if (!entry.notices.has(dispatchId) && decided !== wait.since) {
        entry.notices.set(dispatchId, {
          from: worker.from,
          since: wait.since,
          commands: wait.commands,
          paneKey,
          ...(entry.chat ? { chat: true as const } : {}),
          lastOutput: row?.lastAssistantMessage
        })
      }
    }
  }

  /** A restart re-arms a recorded wait from its stored rest. */
  restore(
    db: OrchestrationDb,
    dispatchId: string,
    wait: { since: number; paneKey: string; chat?: true; commands?: string[] },
    mode: Entry['mode']
  ): boolean {
    const stored = storedRest(db, dispatchId)
    if (!stored || this.personDecides.get(dispatchId) === wait.since) {
      return false
    }
    const entry = this.entryFor(wait.paneKey, wait.since, mode, wait.chat === true)
    entry.notices.set(dispatchId, {
      from: stored.from,
      since: wait.since,
      commands: wait.commands ?? [],
      paneKey: wait.paneKey,
      ...(wait.chat ? { chat: true as const } : {}),
      lastOutput: stored.lastOutput
    })
    return true
  }

  /** A restart found a recorded chat wait its row does not show: with no row, or idle on the same
   *  turn end, and no fallback wake owning it, its silent turn is still noticed. True when armed, so
   *  the stored rest stays as its owner. Another turn is news of its own. */
  restoreUnshown(
    db: OrchestrationDb,
    dispatchId: string,
    recorded: RecordedBackgroundWait,
    row: AgentStatusIpcPayload | null
  ): boolean {
    const { paneKey } = recorded
    const unshown = !row || heldTurnFinished(row, recorded.since)
    return recorded.chat === true && paneKey !== undefined && !recorded.fallbackPending && unshown
      ? this.restore(db, dispatchId, { ...recorded, paneKey }, 'restored')
      : false
  }

  /** Arms only a recorded wait's notice to its coordinator, as a restart does before its sweep
   *  settles which chats it continues. A chat's saved fallback wake, and the live tracking that wakes
   *  it once its tasks end, are the sweep's to arm (`WorkerBackgroundWaits.arm`). A terminal's wait
   *  has neither, so its notice is armed as `arm` arms it. */
  private armNotice(db: OrchestrationDb, dispatchId: string): void {
    const recorded = recordedBackgroundWait(db, dispatchId)
    if (!recorded?.chat) {
      this.panes.arm(db, dispatchId)
    } else if (recorded.paneKey) {
      this.restore(db, dispatchId, { ...recorded, paneKey: recorded.paneKey }, 'early')
    }
  }

  /** A restart's saved fallback wake owns this wait again: an early notice for it is dropped. */
  drop(paneKey: string, dispatchId: string): void {
    const entry = this.entries.get(paneKey)
    if (entry?.notices.delete(dispatchId) && entry.notices.size === 0) {
      this.cancel(paneKey)
    }
  }

  /** The restart left this chat's cut to a person: no notice speaks for its wait. */
  private leaveToPerson(dispatchId: string, since: number): void {
    this.personDecides.set(dispatchId, since)
    for (const entry of this.entries.values()) {
      if (entry.since === since) {
        entry.notices.delete(dispatchId)
      }
    }
  }

  /** The wait ended, was reported another way, or its pane failed to observe: no notice follows. */
  cancel(paneKey: string): void {
    this.entries.get(paneKey)?.cancel()
    this.entries.delete(paneKey)
  }

  private entryFor(paneKey: string, since: number, mode: Entry['mode'], chat: boolean): Entry {
    const current = this.entries.get(paneKey)
    if (current?.since === since) {
      // A live sighting after a restart's custody: Orca records the wait again. The sweep's own
      // arm takes over an early notice.
      if (mode === 'live' || current.mode === 'early') {
        current.mode = mode
      }
      return current
    }
    this.cancel(paneKey)
    const entry: Entry = { since, mode, chat, notices: new Map(), cancel: () => {}, retried: false }
    this.entries.set(paneKey, entry)
    const now = Date.now()
    this.schedule(
      paneKey,
      entry,
      Math.max(since + QUIET_WAIT_NOTICE_AFTER_MS - now, mode === 'live' ? 0 : RESTORED_SETTLE_MS)
    )
    return entry
  }

  private schedule(paneKey: string, entry: Entry, delayMs: number): void {
    entry.cancel = this.deps.setTimer(() => {
      try {
        this.fire(paneKey, entry)
      } catch (error) {
        // A read that threw decides nothing: the notice is looked at again while its entry stands.
        console.warn('[orchestration] a quiet-wait check failed', paneKey, error)
        if (this.entries.get(paneKey) === entry) {
          this.schedule(paneKey, entry, RECHECK_MS)
        }
      }
    }, delayMs).cancel
  }

  private fire(paneKey: string, entry: Entry): void {
    // A cancelled timer whose callback still ran, or one a newer wait replaced.
    if (this.entries.get(paneKey) !== entry) {
      return
    }
    // A timer that fired before the earliest due (the clock moved back) waits out the rest of it.
    const early = entry.since + QUIET_WAIT_NOTICE_AFTER_MS - Date.now()
    if (early > 0) {
      this.schedule(paneKey, entry, early)
      return
    }
    const custodyWait = this.custody.waitFor(entry.notices.keys())
    if (custodyWait > 0) {
      entry.awaitsCustody = true
      this.schedule(paneKey, entry, custodyWait)
      return
    }
    const db = this.deps.getDb()
    if (!db) {
      // Orca is closing: the stored rest outlives this process, and the next one re-arms it.
      this.entries.delete(paneKey)
      return
    }
    const row = this.deps.readHookRow(paneKey)
    const shows = row !== null && agentBackgroundWait(row)?.since === entry.since
    const restartedWait = shows
      ? undefined
      : row === null
        ? ('unseen' as const)
        : heldTurnFinished(row, entry.since)
          ? ('idle' as const)
          : null
    // Live: Orca still records the wait, and the row (or a terminal with none) does not end it.
    const admitted =
      entry.mode === 'live'
        ? this.panes.recordsWait(paneKey, entry.since) &&
          rowsShowWait(row ? [row] : [], {
            since: entry.since,
            ...(entry.chat ? { chat: true as const } : {})
          })
        : entry.chat && restartedWait !== null
    // The row's words are the held turn's only while it still names that turn end.
    const sameTurn = row?.mainAgent?.stateStartedAt === entry.since
    // Identity at fire: the pane still runs this Dispatch. One that runs another Dispatch (a reused
    // pane, a new process) ends the notice. One that resolves to nobody for now holds it while the
    // Dispatch still owes it, until the latest due; from then it is decided as any other.
    const running = admitted && entry.mode === 'live' ? this.panes.workersOf(paneKey, row) : null
    const latest = entry.since + QUIET_WAIT_REPORT_COVERS_MS
    const unresolved = running?.length === 0 && Date.now() < latest
    let failed = false
    let held = false
    let due = Infinity
    for (const [dispatchId, notice] of entry.notices) {
      const outcome: QuietWaitOutcome = !admitted
        ? 'none'
        : unresolved
          ? noticeStillOwed(db, dispatchId, entry.since)
            ? 'held'
            : 'none'
          : running?.length &&
              !running.some((w) => workerTurnStopDispatchId(w.target) === dispatchId)
            ? 'none'
            : this.send(db, dispatchId, {
                ...notice,
                lastOutput: (sameTurn ? row?.lastAssistantMessage : undefined) ?? notice.lastOutput,
                ...(entry.mode !== 'live' && restartedWait ? { restartedWait } : {})
              })
      if (outcome === 'sent' || outcome === 'none') {
        entry.notices.delete(dispatchId)
        if (entry.mode === 'restored') {
          settleRestoredWait(db, dispatchId, entry.since)
        }
      } else if (typeof outcome === 'object') {
        due = Math.min(due, outcome.due)
      }
      failed ||= outcome === 'failed'
      held ||= outcome === 'held'
    }
    if (entry.notices.size === 0) {
      this.entries.delete(paneKey)
      return
    }
    const retry = failed ? (entry.retried ? RECHECK_MS : RETRY_MS) : held ? RECHECK_MS : Infinity
    entry.retried ||= failed
    // A hold or a failure met before the latest due is looked at again by then, so a notice that is
    // free to go then goes then. Past it, a hold that still stands, or a failed send, keeps the
    // cadence above; only a failed last-report read is bounded there (`readLastReport`).
    if ((failed || held) && Date.now() < latest) {
      due = Math.min(due, latest)
    }
    // A report keeps the coordinator informed until its due; that wait is re-armed for the rest.
    this.schedule(paneKey, entry, Math.min(retry, Math.max(0, due - Date.now())))
  }

  private send(db: OrchestrationDb, dispatchId: string, notice: QuietWaitNotice): QuietWaitOutcome {
    try {
      return sendQuietWaitNotice(db, dispatchId, notice, this.deps)
    } catch (error) {
      console.warn('[orchestration] a quiet-wait notice failed', dispatchId, error)
      return 'failed'
    }
  }
}
