/** Chat workers whose turn is open but whose model is not answering. Each working chat worker has one
 *  journal subscription and one timer. Every journal change restarts the stopwatch except a retry row,
 *  so a retry still going is waiting too; a running root tool call, or a prompt waiting on a person,
 *  pauses it. Nothing is read when the timer fires: the changes already said what is open. */
import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { hostJournal, type ChatModelWaitJournal } from './chat-model-wait-journal'
import {
  holdHostSleepWatch,
  hostSleptSince,
  markHostSleep,
  type HostSleepMark
} from '../../../../power/host-sleep-gap'
import {
  reportWorkerModelWait,
  WORKER_QUIET_TOOL_WAIT_MS,
  WORKER_MODEL_WAIT_MS,
  type WorkerModelWaitNotice
} from './worker-model-wait-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

export type { ChatModelWaitJournal } from './chat-model-wait-journal'

type Watch = {
  turnKey: string
  /** The provider turn whose rows this watch last saw open. */
  turnId?: string
  /** Host clock at the last journal change that was not a retry row. */
  activityAt: number
  /** Root tool calls are quiet only until their next streamed output; a host sleep moves `quietFrom`. */
  tools: Map<string, { startedAt: number; lastOutputAt: number; quietFrom: number; name?: string }>
  /** Prompts wait on a person and are covered by the approval watch. */
  paused: Set<string>
  /** Items whose revisions never matter here (messages, reasoning, the turn row): no read needed. */
  plain: Set<string>
  /** Items being read; true when a change landed meanwhile and the read must run again. */
  reading: Map<string, boolean>
  lastRetry?: string
  retried: boolean
  /** Bumped by a journal reset: a read begun before it describes the replaced journal. */
  generation: number
  /** Disposers for recorded stall entries owned by this watch. */
  clearStalls: Set<() => void>
  /** Taken when the timer was armed: a host sleep since then is no tool silence. */
  sleepMark?: HostSleepMark
  /** Held only while a tool runs, the one state whose silence is timed across sleep. */
  releaseSleepWatch?: () => void
  /** The quiet-tool stretch already in mail: unchanged, it is not reported again. */
  reportedQuietKey?: string
  cancelTimer: () => void
  unsubscribe: () => void
}

type Timer = (run: () => void, delayMs: number) => () => void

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
    private readonly now: () => number = Date.now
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
      tools: new Map(),
      paused: new Set(),
      plain: new Set(),
      reading: new Map(),
      retried: false,
      generation: 0,
      clearStalls: new Set(),
      cancelTimer: () => {},
      unsubscribe: () => {}
    }
    this.watches.set(sessionId, watch)
    watch.unsubscribe = this.journal.observe(sessionId, (ids) =>
      this.changed(sessionId, watch, ids)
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
      this.clearWatchStalls(watch)
      watch.cancelTimer()
      watch.releaseSleepWatch?.()
      watch.unsubscribe()
    }
  }

  private clearWatchStalls(watch: Watch): void {
    if (watch.clearStalls.size === 0) {
      return
    }
    for (const clear of watch.clearStalls) {
      clear()
    }
    watch.clearStalls.clear()
  }

  private changed(sessionId: string, watch: Watch, itemIds: readonly string[] | null): void {
    if (!itemIds) {
      watch.generation += 1
      watch.tools.clear()
      holdSleepWatchForTools(watch)
      watch.paused.clear()
      watch.plain.clear()
      watch.reading.clear()
      watch.activityAt = this.now()
      this.clearWatchStalls(watch)
      return
    }
    for (const itemId of itemIds) {
      if (watch.plain.has(itemId)) {
        watch.activityAt = this.now()
        watch.lastRetry = undefined
        this.clearWatchStalls(watch)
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
    watch.activityAt = this.now()
    watch.lastRetry = undefined
    this.clearWatchStalls(watch)
    // A queued follow-up runs as a new provider turn under the same working status.
    if (body.kind === 'turn' && body.state === 'running' && body.turnId !== watch.turnId) {
      if (watch.turnId !== undefined) {
        watch.turnKey = `${sessionId}:${watch.activityAt}`
        watch.retried = false
        watch.lastRetry = undefined
      }
      watch.turnId = body.turnId
    }
    if (body.kind === 'tool-call' && isRootAgentJournalItem(item)) {
      if (body.state === 'running') {
        const prior = watch.tools.get(itemId)
        watch.tools.set(itemId, {
          startedAt: prior?.startedAt ?? watch.activityAt,
          lastOutputAt: watch.activityAt,
          quietFrom: watch.activityAt,
          ...(body.name ? { name: body.name } : {})
        })
      } else {
        watch.tools.delete(itemId)
      }
      holdSleepWatchForTools(watch)
      return
    }
    const pauses =
      (body.kind === 'approval' || body.kind === 'question') && body.resolution.state === 'pending'
    if (pauses) {
      watch.paused.add(itemId)
    } else {
      watch.paused.delete(itemId)
      if (body.kind !== 'tool-call' && body.kind !== 'approval' && body.kind !== 'question') {
        watch.plain.add(itemId)
      }
    }
  }

  private arm(sessionId: string, watch: Watch, delayMs: number): void {
    watch.sleepMark = markHostSleep(delayMs, this.now())
    watch.cancelTimer = this.setTimer(() => this.elapsed(sessionId, watch), delayMs)
  }

  private elapsed(sessionId: string, watch: Watch): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    // Before any rearm replaces the mark: a sleep, even one spent paused, is no tool silence.
    if (watch.tools.size > 0 && watch.sleepMark && hostSleptSince(watch.sleepMark, this.now())) {
      const now = this.now()
      for (const tool of watch.tools.values()) {
        tool.quietFrom = now
      }
      watch.reportedQuietKey = undefined
      this.clearWatchStalls(watch)
    }
    // A prompt has a person to answer it, and its dedicated watch already escalates it.
    if (watch.paused.size > 0) {
      this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
      return
    }
    const quietTool = [...watch.tools.values()].sort((a, b) => a.quietFrom - b.quietFrom)[0]
    if (quietTool) {
      const waited = this.now() - quietTool.quietFrom
      if (waited < WORKER_QUIET_TOOL_WAIT_MS) {
        this.arm(sessionId, watch, WORKER_QUIET_TOOL_WAIT_MS - waited)
        return
      }
      const stretchKey = `${watch.turnKey}:tool:${quietTool.startedAt}:${quietTool.lastOutputAt}`
      // In mail and still shown: activity clears the shown stall, and the next look restores it.
      if (watch.reportedQuietKey === stretchKey && watch.clearStalls.size > 0) {
        this.arm(sessionId, watch, WORKER_QUIET_TOOL_WAIT_MS)
        return
      }
      const reported = this.report(sessionId, {
        kind: 'tool-quiet',
        stretchKey,
        waitedMs: waited,
        ...(quietTool.name ? { toolName: quietTool.name } : {}),
        ...(watch.clearStalls.size === 0
          ? { onStallRecorded: (clear: () => void) => watch.clearStalls.add(clear) }
          : {})
      })
      if (reported) {
        watch.reportedQuietKey = stretchKey
      } else {
        this.clearWatchStalls(watch)
      }
      this.arm(sessionId, watch, WORKER_QUIET_TOOL_WAIT_MS)
      return
    }
    const waited = this.now() - watch.activityAt
    if (waited < WORKER_MODEL_WAIT_MS) {
      this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS - waited)
      return
    }
    this.clearWatchStalls(watch)
    this.report(sessionId, {
      kind: 'waiting',
      stretchKey: `${watch.turnKey}:${watch.activityAt}`,
      waitedMs: waited,
      ...(watch.lastRetry ? { lastSeen: watch.lastRetry } : {}),
      onStallRecorded: (clear) => {
        watch.clearStalls.add(clear)
      }
    })
    this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
  }

  /** True once every open worker Dispatch on the chat has the notice in mail, or needs none. */
  private report(sessionId: string, notice: Omit<WorkerModelWaitNotice, 'from'>): boolean {
    try {
      const db = this.deps.getDb()
      if (!db) {
        return false
      }
      let sent = true
      for (const { dispatch, from } of chatWorkerDispatches(sessionId, db)) {
        sent =
          reportWorkerModelWait(db, { kind: 'local', dispatch }, { ...notice, from }, this.deps) &&
          sent
      }
      return sent
    } catch (error) {
      console.warn('[orchestration] chat model-wait report failed', sessionId, error)
      return false
    }
  }
}

function holdSleepWatchForTools(watch: Watch): void {
  if (watch.tools.size > 0) {
    watch.releaseSleepWatch ??= holdHostSleepWatch()
  } else {
    watch.releaseSleepWatch?.()
    watch.releaseSleepWatch = undefined
  }
}
