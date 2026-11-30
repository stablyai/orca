/** Chat workers whose turn is open but whose model is not answering. Each working chat worker has one
 *  journal subscription and one timer. Every journal change restarts the stopwatch except a retry row,
 *  so a retry still going is waiting too; a running root tool call, or a prompt waiting on a person,
 *  pauses it. When the timer fires only the journal's head is read: the changes already said what is
 *  open. A wait whose last change was a finished root tool call is a stall, told once per that call;
 *  a wait already told at the same head (a watch begun after an Orca restart) is not told again. */
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'
import { hostJournal, type ChatModelWaitJournal } from './chat-model-wait-journal'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { readJournalHead, reportChatModelWait } from './chat-model-wait-report'
import type { ChatModelWait as Watch } from './chat-model-wait-state'
import { journalRowAfter, journalRowRef } from './journal-row-ref'
import { WORKER_MODEL_WAIT_MS, type WorkerModelWaitNotice } from './worker-model-wait-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

type Timer = (run: () => void, delayMs: number) => () => void

const HOST_SLEPT_MS = 60_000
const TURN_START_SLACK_MS = 5_000
// An item read still out may be output that resumed: the notice waits for it, a bounded time.
const READ_SETTLE_MS = 5_000
const READ_SETTLE_MAX_MS = 30_000
// A wake never waits on a journal read that doesn't answer.
const HEAD_DEADLINE_MS = 5_000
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
      turnKey: `${sessionId}:${startedAt}`,
      activityAt: startedAt,
      paused: new Set(),
      plain: new Map(),
      reading: new Map(),
      retried: false,
      generation: 0,
      cancelTimer: () => {},
      unsubscribe: () => {}
    }
    this.watches.set(sessionId, watch)
    watch.unsubscribe = this.journal.observe(sessionId, (ids, cursor) => {
      watch.seen = cursor ?? watch.seen
      this.changed(sessionId, watch, ids)
    })
    this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
    void this.journal
      .latestTurn(sessionId)
      .then((turn) => {
        // Its row is written as the turn starts working: one from before, or written well before, is
        // a restart's.
        const seenFrom = Math.max(this.processStartedAt, startedAt - TURN_START_SLACK_MS)
        watch.blindTurn =
          turn?.turn.state === 'running' && turn.observedAt < seenFrom ? turn.itemId : null
      })
      .catch((error: unknown) => {
        console.warn('[orchestration] reading a chat model-wait start failed', sessionId, error)
      })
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
    }
  }

  private changed(sessionId: string, watch: Watch, itemIds: readonly string[] | null): void {
    if (!itemIds) {
      watch.generation += 1
      watch.paused.clear()
      watch.plain.clear()
      watch.reading.clear()
      watch.activityAt = this.now()
      watch.tool = undefined
      watch.output = undefined
      watch.seen = undefined
      return
    }
    for (const itemId of itemIds) {
      const output = watch.plain.get(itemId)
      if (output !== undefined) {
        watch.activityAt = this.now()
        watch.lastRetry = undefined
        if (output) {
          watch.tool = undefined
        }
      } else if (watch.reading.has(itemId)) {
        // A tool streaming its output commits often: one read in flight, then one for the latest.
        watch.reading.set(itemId, true)
      } else {
        this.read(sessionId, watch, itemId)
      }
    }
  }

  private read(sessionId: string, watch: Watch, itemId: string): void {
    const { generation } = watch
    const current = () => this.watches.get(sessionId) === watch && watch.generation === generation
    watch.reading.set(itemId, false)
    void this.journal
      .item(sessionId, itemId)
      .then((item) => {
        if (item && current()) {
          this.classify(sessionId, watch, item)
        }
      })
      .catch((error: unknown) => {
        console.warn('[orchestration] reading a chat model-wait item failed', sessionId, error)
      })
      .finally(() => {
        if (!current()) {
          return
        }
        const again = watch.reading.get(itemId)
        watch.reading.delete(itemId)
        if (again) {
          this.read(sessionId, watch, itemId)
        }
      })
  }

  private classify(sessionId: string, watch: Watch, item: AgentJournalRenderItem): void {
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
    // A running root tool's output is tool time: the finished call it runs beside still keys the stall.
    const rootTool = body.kind === 'tool-call' && isRootAgentJournalItem(item)
    const output =
      body.kind !== 'turn' && body.kind !== 'status' && !(rootTool && body.state === 'running')
    // Reads land in any order: journal order says whether output followed the tool.
    if (output && !rootTool && (!watch.output || journalRowAfter(item, watch.output))) {
      watch.output = journalRowRef(item)
    }
    if (
      rootTool &&
      body.state !== 'running' &&
      watch.output &&
      !journalRowAfter(item, watch.output)
    ) {
      // Created before output already seen: not the last thing the model did.
    } else if (rootTool && body.state !== 'running') {
      // Parallel calls finish in any order: the newest-created one keys the stall, as at a restart.
      const { tool } = watch
      const newest = !tool || journalRowAfter(item, tool.row)
      const scope = item.turnScope
      watch.tool = newest
        ? {
            row: journalRowRef(item),
            at,
            ...(scope?.kind === 'turn' ? { turn: scope.turnItemId } : {})
          }
        : { ...tool, at }
    } else if (output || (body.kind === 'turn' && body.state !== 'running')) {
      // A turn's end, or a new turn, is past the last turn's tool.
      watch.tool = undefined
    }
    // A queued follow-up runs as a new provider turn under the same working status.
    if (body.kind === 'turn' && body.state === 'running' && body.turnId !== watch.turnId) {
      if (watch.turnId !== undefined) {
        watch.tool = undefined
        watch.turnKey = `${sessionId}:${watch.activityAt}`
        watch.retried = false
        watch.lastRetry = undefined
      }
      watch.turnId = body.turnId
    }
    const pauses =
      (body.kind === 'tool-call' && isRootAgentJournalItem(item) && body.state === 'running') ||
      ((body.kind === 'approval' || body.kind === 'question') &&
        body.resolution.state === 'pending')
    if (pauses) {
      watch.paused.add(itemId)
    } else {
      watch.paused.delete(itemId)
      // A turn row is read every time: its end is past the turn's tool.
      if (
        body.kind !== 'tool-call' &&
        body.kind !== 'approval' &&
        body.kind !== 'question' &&
        body.kind !== 'turn'
      ) {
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
    // A tool or person ending is itself a change, which restarts the stopwatch from there.
    if (watch.paused.size > 0) {
      this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
      return
    }
    const waited = now - watch.activityAt
    if (waited < WORKER_MODEL_WAIT_MS) {
      this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS - waited)
      return
    }
    const quiet = this.quietKey(watch)
    if (watch.told === quiet) {
      this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
      return
    }
    // It arms its own recheck.
    if (this.settling(sessionId, watch)) {
      return
    }
    const { activityAt } = watch
    const head = readJournalHead(
      this.journal,
      sessionId,
      watch,
      activityAt,
      this.setTimer,
      HEAD_DEADLINE_MS
    )
    void head.then((head) => {
      if (this.watches.get(sessionId) !== watch || watch.activityAt !== activityAt) {
        // A change meanwhile restarted the stopwatch, and the timer armed below tells of it.
        return
      }
      if (this.settling(sessionId, watch, true)) {
        return
      }
      // Reads still out after the bound may be output: the wake goes, without the stall label,
      // and not under the head, which a quiet after those reads would share.
      const { seen } = watch
      const settled = watch.reading.size === 0
      const tool = settled ? this.labelledTool(watch) : undefined
      const named =
        head && settled && (!seen || (seen.epoch === head.epoch && head.sequence <= seen.sequence))
      const notice: Omit<WorkerModelWaitNotice, 'from'> = {
        kind: 'waiting',
        // Any journal write moves the head (its epoch is new per journal, its sequence only
        // grows): one head is one quiet, also for a watch begun after an Orca restart. Without
        // it, the quiet's own identity.
        stretchKey: named ? `head:${head.epoch}:${head.sequence}` : quiet,
        // A context-usage row after the tool moves the stopwatch, not the stall's start.
        waitedMs: this.now() - (tool?.at ?? activityAt),
        ...(tool ? { afterTool: true, toolReturnedAt: tool.at } : {}),
        ...(watch.lastRetry ? { lastSeen: watch.lastRetry } : {})
      }
      // One told without its label keeps the stall's own notice for a settled look.
      if (this.report(sessionId, notice)) {
        watch.told = tool || !watch.tool ? quiet : `${watch.turnKey}:${activityAt}`
      }
    })
    this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
  }

  /** In a turn begun before the watch, a parallel call may still run unseen: no stall label. */
  private labelledTool(watch: Watch): Watch['tool'] {
    const { tool, blindTurn } = watch
    return tool && blindTurn !== undefined && tool.turn !== blindTurn ? tool : undefined
  }

  private quietKey(watch: Watch): string {
    const tool = this.labelledTool(watch)
    return tool ? `tool:${tool.row.itemId}` : `${watch.turnKey}:${watch.activityAt}`
  }

  /** An item read still out may be output that resumed: wait for it, but never past the bound. */
  private settling(sessionId: string, watch: Watch, rearm = false): boolean {
    const now = this.now()
    if (watch.settle?.activityAt !== watch.activityAt) {
      watch.settle = { activityAt: watch.activityAt, since: now }
    }
    if (watch.reading.size === 0 || now - watch.settle.since >= READ_SETTLE_MAX_MS) {
      return false
    }
    if (rearm) {
      watch.cancelTimer()
    }
    this.arm(sessionId, watch, READ_SETTLE_MS)
    return true
  }

  private report(sessionId: string, notice: Omit<WorkerModelWaitNotice, 'from'>): boolean {
    return reportChatModelWait(this.deps, sessionId, notice)
  }
}
