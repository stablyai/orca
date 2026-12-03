import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import {
  hostJournal,
  readChatModelWaitItem,
  type ChatModelWaitItemReads,
  type ChatModelWaitJournal
} from './chat-model-wait-journal'
import { ChatWorkerQuietTools, type RunningChatTool } from './chat-worker-quiet-tools'
import { holdHostSleepWatch, quietToolAwakeNow } from '../../../../power/host-sleep-gap'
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
  turnId?: string
  /** Host clock at the last journal change that was not a retry row. */
  activityAt: number
  tools: ChatWorkerQuietTools
  paused: Set<string>
  pausedAt?: number
  plain: Map<string, string | null>
  reading: ChatModelWaitItemReads
  lastRetry?: string
  retried: boolean
  /** Disposers for recorded stall entries owned by this watch. */
  clearStalls: Set<() => void>
  reportedTool?: RunningChatTool
  releaseSleepWatch?: () => void
  reportedStretchKey?: string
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
      tools: new ChatWorkerQuietTools(),
      paused: new Set(),
      plain: new Map(),
      reading: new Map(),
      retried: false,
      clearStalls: new Set(),
      cancelTimer: () => {},
      unsubscribe: () => {}
    }
    this.watches.set(sessionId, watch)
    watch.unsubscribe = this.journal.observe(
      sessionId,
      (ids, removed) => this.changed(sessionId, watch, ids, removed),
      (item) => this.watches.get(sessionId) === watch && this.classify(sessionId, watch, item)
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
      watch.reading.clear()
      this.clearWatchStalls(watch)
      watch.cancelTimer()
      watch.releaseSleepWatch?.()
      watch.unsubscribe()
    }
  }

  private clearWatchStalls(watch: Watch): void {
    for (const clear of watch.clearStalls) {
      clear()
    }
    watch.clearStalls.clear()
  }

  private recordActivity(watch: Watch, tool?: RunningChatTool): boolean {
    watch.activityAt = this.now()
    watch.lastRetry = undefined
    if (tool) {
      tool.lastOutputAt = watch.activityAt
      tool.quietFrom = quietToolAwakeNow(watch.activityAt)
    }
    if (watch.clearStalls.size && (!watch.reportedTool || watch.reportedTool === tool)) {
      this.clearWatchStalls(watch)
    }
    return tool !== undefined && tool === watch.reportedTool
  }

  private changed(
    sessionId: string,
    watch: Watch,
    itemIds: readonly string[] | null,
    removed?: ReadonlySet<string>
  ): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    if (!itemIds) {
      watch.reportedTool = undefined
      watch.tools.clear()
      watch.paused.clear()
      watch.plain.clear()
      watch.reading.clear()
      this.recordActivity(watch)
      return this.syncSleepWatch(sessionId, watch)
    }
    for (const itemId of removed ?? []) {
      if (watch.reportedTool?.itemId === itemId) {
        this.clearWatchStalls(watch)
      }
      watch.tools.remove(itemId)
      watch.paused.delete(itemId)
      watch.plain.delete(itemId)
      watch.reading.delete(itemId)
    }
    let toolResumed = false
    for (const itemId of itemIds) {
      if (removed?.has(itemId)) {
        continue
      }
      const parentRef = watch.plain.get(itemId)
      const tool = watch.tools.progressOwner(itemId, parentRef ?? undefined)
      if (tool || parentRef !== undefined) {
        toolResumed = this.recordActivity(watch, tool) || toolResumed
      }
      if (parentRef !== undefined) {
        continue
      }
      const pending = watch.reading.get(itemId)
      if (pending) {
        // A tool streaming its output commits often: one read in flight, then one for the latest.
        pending.changed = true
      } else {
        readChatModelWaitItem(this.journal, sessionId, watch.reading, itemId, (item) =>
          this.classify(sessionId, watch, item)
        )
      }
    }
    if (removed?.size) {
      this.recordActivity(watch)
    }
    if (removed?.size || toolResumed) {
      this.syncSleepWatch(sessionId, watch, toolResumed)
    }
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
    const tool = watch.tools.running.get(itemId)
    const toolResumed = this.recordActivity(
      watch,
      tool ? undefined : watch.tools.progressOwner(itemId, item.providerParentRef)
    )
    watch.tools.observe(item, watch.activityAt)
    // A queued follow-up runs as a new provider turn under the same working status.
    if (body.kind === 'turn' && body.state === 'running' && body.turnId !== watch.turnId) {
      if (watch.turnId !== undefined) {
        watch.turnKey = `${sessionId}:${watch.activityAt}`
        watch.retried = false
      }
      watch.turnId = body.turnId
    }
    if (body.kind === 'approval' || body.kind === 'question') {
      if (body.resolution.state === 'pending') {
        watch.paused.add(itemId)
        this.clearWatchStalls(watch)
      } else {
        watch.paused.delete(itemId)
      }
    } else if (body.kind !== 'tool-call') {
      watch.plain.set(itemId, item.providerParentRef ?? null)
    }
    this.syncSleepWatch(sessionId, watch, toolResumed)
  }

  private syncSleepWatch(sessionId: string, watch: Watch, toolResumed = false): void {
    const resumed = watch.pausedAt !== undefined && watch.paused.size === 0
    if (watch.paused.size > 0) {
      watch.pausedAt ??= quietToolAwakeNow(watch.activityAt)
    } else if (watch.pausedAt !== undefined) {
      // Exclude pauses while the sleep sampler is off.
      const awakeAt = quietToolAwakeNow(watch.activityAt)
      for (const tool of watch.tools.running.values()) {
        tool.quietFrom += Math.max(0, awakeAt - Math.max(watch.pausedAt, tool.quietFrom))
      }
      watch.pausedAt = undefined
    }
    if (watch.tools.running.size > 0 && watch.paused.size === 0) {
      watch.releaseSleepWatch ??= holdHostSleepWatch()
    } else {
      watch.releaseSleepWatch?.()
      watch.releaseSleepWatch = undefined
    }
    const reported = watch.reportedTool
    if (resumed || toolResumed || (reported && !watch.tools.running.has(reported.itemId))) {
      watch.cancelTimer()
      this.elapsed(sessionId, watch)
    }
  }

  private arm(sessionId: string, watch: Watch, delayMs: number): void {
    watch.cancelTimer = this.setTimer(() => this.elapsed(sessionId, watch), delayMs)
  }

  private elapsed(sessionId: string, watch: Watch): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    const db = this.deps.getDb()
    const owners = db && chatWorkerDispatches(sessionId, db)
    if (!owners?.length) {
      return this.end(sessionId)
    }
    watch.reportedTool = undefined
    const now = this.now()
    if (watch.paused.size > 0) {
      return this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
    }
    const tool = watch.tools.quietest()
    const waited = tool ? quietToolAwakeNow(now) - tool.quietFrom : now - watch.activityAt
    const limit = tool ? WORKER_QUIET_TOOL_WAIT_MS : WORKER_MODEL_WAIT_MS
    if (waited < limit) {
      return this.arm(sessionId, watch, Math.min(limit - waited, WORKER_MODEL_WAIT_MS))
    }
    const stretch = tool ? `${tool.itemId}:${tool.lastOutputAt}` : watch.activityAt
    const stretchKey = `${watch.turnKey}:${stretch}`
    // The same mail id lets us restore a cleared stall without waking the coordinator again.
    if (watch.reportedStretchKey !== stretchKey || watch.clearStalls.size === 0) {
      this.clearWatchStalls(watch)
      const notice: Omit<WorkerModelWaitNotice, 'from'> = {
        kind: tool ? 'tool-quiet' : 'waiting',
        stretchKey,
        waitedMs: waited,
        ...(tool ? { toolName: tool.name } : { lastSeen: watch.lastRetry }),
        onStallRecorded: (clear) => watch.clearStalls.add(clear)
      }
      if (this.report(sessionId, notice, db, owners)) {
        watch.reportedStretchKey = stretchKey
      }
    }
    watch.reportedTool = tool
    this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
  }

  /** True once every open worker Dispatch on the chat has the notice in mail, or needs none. */
  private report(
    sessionId: string,
    notice: Omit<WorkerModelWaitNotice, 'from'>,
    db = this.deps.getDb(),
    owners?: ReturnType<typeof chatWorkerDispatches>
  ): boolean {
    try {
      if (!db) {
        return false
      }
      let sent = true
      for (const { dispatch, from } of owners ?? chatWorkerDispatches(sessionId, db)) {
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
