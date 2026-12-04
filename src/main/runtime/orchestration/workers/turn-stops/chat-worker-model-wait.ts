import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { hostJournal, type ChatModelWaitJournal } from './chat-model-wait-journal'
import { ChatWorkerQuietTools, type RunningChatTool } from './chat-worker-quiet-tools'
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
  attention: boolean
  lastRetry?: string
  retried: boolean
  /** Disposers for recorded stall entries owned by this watch. */
  clearStalls: Set<() => void>
  reportedTool?: RunningChatTool
  recheckPending: boolean
  reportedStretchKey?: string
  seeding: boolean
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
    private readonly deps: WorkerTurnStopReportDeps & {
      isWaitingForQuestion?: (dispatchId: string) => boolean
    },
    private readonly journal: ChatModelWaitJournal = hostJournal,
    private readonly setTimer: Timer = unrefTimer,
    private readonly now: () => number = Date.now
  ) {}

  /** A chat's working edge starts its watch, if a worker Dispatch is open on it; an idle edge ends
   *  it. An attention edge (a prompt waiting on a person) keeps it: the prompt row pauses it. */
  observe(sessionId: string, status: 'working' | 'attention' | 'idle' | null): void {
    if (status === 'attention') {
      const watch = this.watches.get(sessionId)
      if (watch && !watch.attention) {
        watch.attention = true
        this.clearWatchStalls(watch)
        watch.tools.updatePause(true, this.now())
      }
      return
    }
    if (status !== 'working') {
      this.end(sessionId)
      return
    }
    const existing = this.watches.get(sessionId)
    if (existing) {
      if (existing.attention) {
        existing.attention = false
        this.recordActivity(existing)
        this.finishJournalChanges(sessionId, existing)
      }
      return
    }
    const db = this.deps.getDb()
    if (!db || chatWorkerDispatches(sessionId, db).length === 0) {
      return
    }
    const startedAt = this.now()
    const watch: Watch = {
      turnKey: `${sessionId}:${startedAt}`,
      activityAt: startedAt,
      tools: new ChatWorkerQuietTools(),
      paused: new Set(),
      attention: false,
      retried: false,
      recheckPending: false,
      seeding: false,
      clearStalls: new Set(),
      cancelTimer: () => {},
      unsubscribe: () => {}
    }
    this.watches.set(sessionId, watch)
    watch.unsubscribe = this.journal.observe(
      sessionId,
      (items, removed) => this.changed(sessionId, watch, items, removed),
      () => {
        watch.seeding = false
      }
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
      watch.unsubscribe()
    }
  }

  private clearWatchStalls(watch: Watch): void {
    for (const clear of watch.clearStalls) {
      clear()
    }
    watch.clearStalls.clear()
  }

  private recordActivity(watch: Watch, tool?: RunningChatTool): void {
    watch.activityAt = this.now()
    watch.lastRetry = undefined
    if (tool) {
      tool.lastOutputAt = watch.activityAt
      tool.quietFrom = watch.activityAt
      watch.recheckPending ||= tool === watch.reportedTool
    }
    if (watch.clearStalls.size && (!watch.reportedTool || watch.reportedTool === tool)) {
      this.clearWatchStalls(watch)
    }
  }

  private changed(
    sessionId: string,
    watch: Watch,
    items: readonly AgentJournalRenderItem[] | null,
    removed?: readonly string[]
  ): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    if (!items) {
      watch.seeding = true
      watch.reportedTool = undefined
      watch.tools.clear()
      watch.paused.clear()
      this.recordActivity(watch)
      return this.finishJournalChanges(sessionId, watch)
    }
    for (const item of items) {
      this.classify(sessionId, watch, item)
    }
    for (const itemId of removed ?? []) {
      if (watch.reportedTool?.itemId === itemId) {
        this.clearWatchStalls(watch)
      }
      watch.tools.remove(itemId)
      watch.paused.delete(itemId)
    }
    if (removed?.length) {
      this.recordActivity(watch)
    }
    this.finishJournalChanges(sessionId, watch)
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
    this.recordActivity(watch, watch.tools.progressOwner(itemId, item.providerParentRef))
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
    }
  }

  private finishJournalChanges(sessionId: string, watch: Watch): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    const resumed = watch.tools.updatePause(
      watch.attention || watch.paused.size > 0,
      watch.activityAt
    )
    const reported = watch.reportedTool
    if (
      resumed ||
      watch.recheckPending ||
      (reported && !watch.tools.running.has(reported.itemId))
    ) {
      watch.recheckPending = false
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
    watch.reportedTool = undefined
    const now = this.now()
    if (watch.seeding || watch.attention || watch.paused.size > 0) {
      return this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
    }
    const tool = watch.tools.quietest()
    const waited = now - (tool?.quietFrom ?? watch.activityAt)
    const limit = tool ? WORKER_QUIET_TOOL_WAIT_MS : WORKER_MODEL_WAIT_MS
    if (waited < limit) {
      return this.arm(sessionId, watch, Math.min(limit - waited, WORKER_MODEL_WAIT_MS))
    }
    const stretch = tool ? `${tool.itemId}:${tool.lastOutputAt}` : watch.activityAt
    const stretchKey = `${watch.turnKey}:${stretch}`
    const reported = watch.reportedStretchKey === stretchKey && watch.clearStalls.size > 0
    if (!reported) {
      this.clearWatchStalls(watch)
    }
    if (
      this.report(
        sessionId,
        {
          kind: tool ? 'tool-quiet' : 'waiting',
          stretchKey,
          waitedMs: waited,
          ...(tool ? { toolName: tool.name } : { lastSeen: watch.lastRetry }),
          onStallRecorded: (clear) => watch.clearStalls.add(clear)
        },
        reported
      )
    ) {
      watch.reportedStretchKey = stretchKey
    }
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    watch.reportedTool = tool
    this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
  }

  /** True once every open worker Dispatch on the chat has the notice in mail, or needs none. */
  private report(
    sessionId: string,
    notice: Omit<WorkerModelWaitNotice, 'from'>,
    reported = false
  ): boolean {
    try {
      const db = this.deps.getDb()
      const owners = db ? chatWorkerDispatches(sessionId, db) : []
      if (!db || owners.length === 0) {
        this.end(sessionId)
        return false
      }
      if (reported) {
        return true
      }
      if (
        notice.kind === 'tool-quiet' &&
        owners.some(
          ({ dispatch }) =>
            this.deps.isWaitingForMail(`dispatch:${dispatch.id}`) ||
            this.deps.isWaitingForQuestion?.(dispatch.id)
        )
      ) {
        return false
      }
      let sent = true
      for (const { dispatch, from } of owners) {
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
