/** Chat workers whose turn is open but whose model is not answering. Each working chat worker has one
 *  journal subscription and one timer. Every journal change restarts the stopwatch except a retry row,
 *  so a retry still going is waiting too; a running root tool call, or a prompt waiting on a person,
 *  pauses it. Each changed row is read on its own, and its effect is placed at the commit that last
 *  changed it, so reads may land in any order. Nothing is read when the timer fires. A wait whose
 *  last change was a finished root tool (its call row, or the diff it wrote) is a stall; a wait is
 *  told once per journal head, so a watch begun after an Orca restart over the same head is not told
 *  again. */
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'
import { hostJournal, type ChatModelWaitJournal } from './chat-model-wait-journal'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { reportChatModelWait } from './chat-model-wait-report'
import {
  BLIND_UNKNOWN,
  labelledTool,
  quietKey,
  readsOut,
  type ChatModelWait as Watch
} from './chat-model-wait-state'
import { journalRowRef } from './journal-row-ref'
import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import { WORKER_MODEL_WAIT_MS, type WorkerModelWaitNotice } from './worker-model-wait-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

type Timer = (run: () => void, delayMs: number) => () => void

const HOST_SLEPT_MS = 60_000
const TURN_START_SLACK_MS = 5_000
// An item read still out may be output that resumed: the notice waits for it, a bounded time.
const READ_SETTLE_MS = 5_000
const READ_SETTLE_MAX_MS = 30_000
// A turn begun before this process may have tools running that no watch here saw start.
const PROCESS_STARTED_AT = Date.now() - process.uptime() * 1000

const unrefTimer: Timer = (run, delayMs) => {
  const timer = setTimeout(run, delayMs)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export class ChatWorkerModelWait {
  private readonly watches = new Map<string, Watch>()

  constructor(
    private readonly deps: WorkerTurnStopReportDeps,
    private readonly journal: ChatModelWaitJournal = hostJournal,
    private readonly setTimer: Timer = unrefTimer,
    private readonly now: () => number = Date.now,
    private readonly processStartedAt = PROCESS_STARTED_AT
  ) {}

  /** A chat's working edge starts its watch, if a worker Dispatch is open on it; an idle edge ends
   *  it. An attention edge (a prompt waiting on a person) keeps it: the prompt row pauses it. */
  observe(sessionId: string, status: 'working' | 'attention' | 'idle' | null): void {
    if (status === 'attention') {
      return
    }
    if (status !== 'working') {
      this.end(sessionId)
      return
    }
    const db = this.deps.getDb()
    if (this.watches.has(sessionId) || !db || chatWorkerDispatches(sessionId, db).length === 0) {
      return
    }
    const startedAt = this.now()
    const watch: Watch = {
      startedAt,
      turnKey: `${sessionId}:${startedAt}`,
      activityAt: startedAt,
      paused: new Set(),
      plain: new Map(),
      reading: new Map(),
      lastOther: 0,
      turnsBegun: new Set(),
      retried: false,
      generation: 0,
      cancelTimer: () => {},
      unsubscribe: () => {}
    }
    this.watches.set(sessionId, watch)
    watch.unsubscribe = this.journal.observe(sessionId, (ids, cursor) =>
      this.changed(sessionId, watch, ids, cursor)
    )
    this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
  }

  dispose(): void {
    for (const sessionId of this.watches.keys()) {
      this.end(sessionId)
    }
  }

  /** The chat's work is settled: its watch ends whatever edge comes next. */
  end(sessionId: string): void {
    const watch = this.watches.get(sessionId)
    if (watch) {
      this.watches.delete(sessionId)
      watch.cancelTimer()
      watch.unsubscribe()
      watch.turnRead?.abort()
    }
  }

  private changed(
    sessionId: string,
    watch: Watch,
    itemIds: readonly string[] | null,
    cursor: AgentJournalCursor | undefined
  ): void {
    if (!itemIds) {
      watch.generation += 1
      watch.paused.clear()
      watch.plain.clear()
      watch.reading.clear()
      watch.activityAt = this.now()
      watch.tool = undefined
      watch.lastOther = cursor?.sequence ?? 0
      watch.seen = cursor
      return
    }
    watch.seen = cursor ?? watch.seen
    const seq = cursor?.sequence ?? 0
    for (const itemId of itemIds) {
      const output = watch.plain.get(itemId)
      if (output !== undefined) {
        watch.activityAt = this.now()
        watch.lastRetry = undefined
        if (output) {
          watch.lastOther = Math.max(watch.lastOther, seq)
        }
        continue
      }
      // A paused row's revision is the tool or prompt moving: activity, whatever its read says.
      if (watch.paused.has(itemId)) {
        watch.activityAt = this.now()
      }
      const reading = watch.reading.get(itemId)
      if (reading) {
        // A tool streaming its output commits often: one read in flight, then one for the latest.
        reading.again = true
        reading.seq = seq
      } else {
        this.read(sessionId, watch, itemId, seq)
      }
    }
  }

  private read(sessionId: string, watch: Watch, itemId: string, seq: number): void {
    const { generation } = watch
    const current = () => this.watches.get(sessionId) === watch && watch.generation === generation
    const reading = { again: false, seq }
    watch.reading.set(itemId, reading)
    void this.journal
      .item(sessionId, itemId)
      .then((item) => {
        if (item && current()) {
          this.classify(sessionId, watch, item, reading.seq)
        }
      })
      .catch((error: unknown) => {
        // A row unread can't hold the wake: its pause ends, and the quiet is told unlabelled.
        if (current()) {
          watch.paused.delete(itemId)
        }
        console.warn('[orchestration] reading a chat model-wait item failed', sessionId, error)
      })
      .finally(() => {
        if (current() && watch.reading.get(itemId) === reading) {
          watch.reading.delete(itemId)
          if (reading.again) {
            this.read(sessionId, watch, itemId, reading.seq)
          }
        }
      })
  }

  /** `seq`: the commit that last changed the row, which places it among the others. */
  private classify(
    sessionId: string,
    watch: Watch,
    item: AgentJournalRenderItem,
    seq: number
  ): void {
    const at = this.now()
    const { body, itemId } = item
    if (body.kind === 'status' && body.failure?.kind === 'providerRetrying') {
      watch.lastRetry = body.text
      // Until it is in mail: the same id makes a second try after a failed write no duplicate.
      watch.retried ||= this.report(sessionId, {
        kind: 'retrying',
        stretchKey: watch.turnKey,
        lastSeen: body.text
      })
      return
    }
    watch.activityAt = at
    watch.lastRetry = undefined
    const root = isRootAgentJournalItem(item)
    const running = body.kind === 'tool-call' && root && body.state === 'running'
    // A root tool's end: its call row finishing, or the diff a file edit writes for it.
    const toolDone =
      root && ((body.kind === 'tool-call' && body.state !== 'running') || body.kind === 'diff')
    // A status row is output only as a plan the model writes; a context-usage update is not.
    const output =
      (body.kind === 'status' && body.presentation === 'plan-document') ||
      (body.kind !== 'turn' && body.kind !== 'status' && !running && !toolDone)
    if (toolDone && (!watch.tool || seq >= watch.tool.seq)) {
      const scope = item.turnScope
      watch.tool = {
        row: journalRowRef(item),
        seq,
        at,
        ...(scope?.kind === 'turn' ? { turn: scope.turnItemId } : {})
      }
      this.readStartTurn(sessionId, watch)
    }
    // Output after the tool, and a turn's end, are past it.
    if (output || (body.kind === 'turn' && body.state !== 'running')) {
      watch.lastOther = Math.max(watch.lastOther, seq)
    }
    // A queued follow-up runs as a new provider turn under the same working status.
    if (body.kind === 'turn' && body.state === 'running' && body.turnId !== watch.turnId) {
      if (item.observedAt >= watch.startedAt) {
        watch.turnsBegun.add(itemId)
      }
      if (watch.turnId !== undefined) {
        watch.lastOther = Math.max(watch.lastOther, seq)
        watch.turnKey = `${sessionId}:${watch.activityAt}`
        watch.retried = false
        watch.lastRetry = undefined
      }
      watch.turnId = body.turnId
    }
    const pauses =
      running ||
      ((body.kind === 'approval' || body.kind === 'question') &&
        body.resolution.state === 'pending')
    if (pauses) {
      watch.paused.add(itemId)
    } else {
      watch.paused.delete(itemId)
      // Rows whose revisions never change what they are need no read again; a root tool's,
      // a prompt's and a turn's do.
      const changes =
        (root && (body.kind === 'tool-call' || body.kind === 'diff')) ||
        body.kind === 'approval' ||
        body.kind === 'question' ||
        body.kind === 'turn'
      if (!changes) {
        watch.plain.set(itemId, output)
      }
    }
  }

  private arm(sessionId: string, watch: Watch, delayMs: number): void {
    const dueAt = this.now() + delayMs
    watch.cancelTimer = this.setTimer(() => this.elapsed(sessionId, watch, dueAt), delayMs)
  }

  private elapsed(sessionId: string, watch: Watch, dueAt: number): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    const now = this.now()
    // Fired long after it was due: the machine slept, and the provider gets a stretch to reconnect.
    if (now - dueAt > HOST_SLEPT_MS) {
      watch.graceUntil = now + WORKER_MODEL_WAIT_MS
    }
    if (watch.graceUntil !== undefined && now < watch.graceUntil) {
      this.arm(sessionId, watch, watch.graceUntil - now)
      return
    }
    // A tool or person ending is itself a change, which restarts the stopwatch from there. A paused
    // row being read again may have ended: that is a read still out, which the bound below covers.
    if ([...watch.paused].some((itemId) => !watch.reading.has(itemId))) {
      this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
      return
    }
    const waited = now - watch.activityAt
    if (waited < WORKER_MODEL_WAIT_MS) {
      this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS - waited)
      return
    }
    const quiet = quietKey(watch)
    // Told: again only as another quiet, or once the stall's label is known for a told one.
    if (watch.told === quiet) {
      this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
      return
    }
    this.readStartTurn(sessionId, watch)
    // It arms its own recheck.
    if (this.settling(sessionId, watch)) {
      return
    }
    const { activityAt, seen } = watch
    // Reads still out after the bound may be output: the wake goes, without the stall label, and
    // not under the head, which a quiet after those reads would share.
    const settled = !readsOut(watch)
    const tool = settled ? labelledTool(watch) : undefined
    const notice: Omit<WorkerModelWaitNotice, 'from'> = {
      kind: 'waiting',
      // Every row up to the head is read: one head is one quiet, also for a watch begun after an
      // Orca restart (its epoch is new per journal, and its sequence only grows).
      stretchKey: settled && seen ? `head:${seen.epoch}:${seen.sequence}` : quiet,
      // A context-usage row after the tool moves the stopwatch, not the stall's start.
      waitedMs: now - (tool?.at ?? activityAt),
      ...(tool ? { afterTool: true, toolReturnedAt: tool.at } : {}),
      ...(watch.lastRetry ? { lastSeen: watch.lastRetry } : {})
    }
    if (this.report(sessionId, notice)) {
      watch.told = tool ? quiet : `${watch.turnKey}:${activityAt}`
      watch.toldTool = tool?.row.itemId ?? watch.toldTool
    }
    this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
  }

  /** Whether the turn a finished tool ran in began before the watch: read once, when a root tool
   *  first finishes, so a watch that never sees one never reads it. */
  private readStartTurn(sessionId: string, watch: Watch): void {
    if (!watch.tool || watch.blindTurn !== undefined || watch.turnRead) {
      return
    }
    watch.turnRead = new AbortController()
    void this.journal
      .latestTurn(sessionId, watch.turnRead.signal)
      .then((turn) => {
        // Its row is written as the turn starts working: one from before this process, or
        // written well before the watch, is a restart's.
        const seenFrom = Math.max(this.processStartedAt, watch.startedAt - TURN_START_SLACK_MS)
        watch.blindTurn =
          turn?.turn.state === 'running' && turn.observedAt < seenFrom ? turn.itemId : null
      })
      .catch((error: unknown) => {
        // Unknown: only a turn this watch saw begin can have its quiet told as a stall.
        watch.blindTurn = BLIND_UNKNOWN
        console.warn('[orchestration] reading a chat model-wait start failed', sessionId, error)
      })
  }

  /** An item read still out may be output that resumed: wait for it, but never past the bound. */
  private settling(sessionId: string, watch: Watch): boolean {
    const now = this.now()
    if (watch.settle?.activityAt !== watch.activityAt) {
      watch.settle = { activityAt: watch.activityAt, since: now }
    }
    if (!readsOut(watch) || now - watch.settle.since >= READ_SETTLE_MAX_MS) {
      return false
    }
    this.arm(sessionId, watch, READ_SETTLE_MS)
    return true
  }

  private report(sessionId: string, notice: Omit<WorkerModelWaitNotice, 'from'>): boolean {
    return reportChatModelWait(this.deps, sessionId, notice)
  }
}
