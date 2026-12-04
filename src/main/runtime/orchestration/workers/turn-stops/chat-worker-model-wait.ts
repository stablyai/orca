import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { hostJournal, type ChatModelWaitJournal } from './chat-model-wait-journal'
import { ChatWorkerQuietTools, type RunningChatTool } from './chat-worker-quiet-tools'
import {
  clearChatWorkerModelWaitStalls,
  reportChatWorkerModelWait,
  type ChatWorkerModelWaitDeps,
  type ChatWorkerModelWaitReportState
} from './chat-worker-model-wait-report'
import {
  WORKER_QUIET_TOOL_WAIT_MS,
  WORKER_MODEL_WAIT_MS,
  type WorkerModelWaitNotice
} from './worker-model-wait-report'

export type { ChatModelWaitJournal } from './chat-model-wait-journal'

type Watch = ChatWorkerModelWaitReportState & {
  turnKey: string
  turnItemId?: string
  /** Host clock at the last journal change that was not a retry row. */
  activityAt: number
  tools: ChatWorkerQuietTools
  paused: Set<string>
  attention: boolean
  lastRetry?: string
  retried: boolean
  reportedTool?: RunningChatTool
  recheckPending: boolean
  reportedStretchKey?: string
  seeding: boolean
  retrySeed?: () => void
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
    private readonly deps: ChatWorkerModelWaitDeps,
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
        clearChatWorkerModelWaitStalls(watch)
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
      reportedOwners: new Set(),
      clearStalls: new Set(),
      cancelTimer: () => {},
      unsubscribe: () => {}
    }
    this.watches.set(sessionId, watch)
    const unsubscribe = this.journal.observe(
      sessionId,
      (items, removed) => this.changed(sessionId, watch, items, removed),
      (state) => {
        if (state === 'ended') {
          this.end(sessionId)
          return
        }
        watch.seeding = state !== 'ready'
        watch.retrySeed = typeof state === 'function' ? state : undefined
      }
    )
    if (this.watches.get(sessionId) !== watch) {
      unsubscribe()
      return
    }
    watch.unsubscribe = unsubscribe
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
      clearChatWorkerModelWaitStalls(watch)
      watch.cancelTimer()
      watch.unsubscribe()
    }
  }

  private recordActivity(watch: Watch, tool?: RunningChatTool): void {
    watch.activityAt = this.now()
    watch.lastRetry = undefined
    if (tool) {
      tool.lastOutputAt = watch.activityAt
      tool.quietFrom = watch.activityAt
      watch.recheckPending ||= tool === watch.reportedTool
    }
    clearChatWorkerModelWaitStalls(watch)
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
      watch.retrySeed = undefined
      watch.reportedTool = undefined
      watch.turnItemId = undefined
      watch.tools.clear()
      watch.paused.clear()
      this.recordActivity(watch)
      return this.finishJournalChanges(sessionId, watch)
    }
    for (const item of items) {
      const turn = readAgentJournalTurn(item.body)
      if (!turn || !isRootAgentJournalItem(item)) {
        continue
      }
      // A queued follow-up can start under the same working status.
      if (turn.state === 'running' && item.itemId !== watch.turnItemId) {
        watch.turnItemId = item.itemId
        watch.turnKey = `${sessionId}:${item.itemId}`
        watch.retried = false
        watch.tools.clear()
      } else if (turn.state !== 'running' && item.itemId === watch.turnItemId) {
        watch.turnItemId = undefined
        watch.tools.clear()
      }
    }
    for (const item of items) {
      this.classify(sessionId, watch, item)
    }
    for (const itemId of removed ?? []) {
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
    if (item.turnScope?.kind === 'turn' && item.turnScope.turnItemId !== watch.turnItemId) {
      return
    }
    if (body.kind === 'status' && body.failure?.kind === 'providerRetrying') {
      watch.lastRetry = body.text
      // Until it is in mail: the same id makes a second try after a failed write no duplicate.
      watch.retried ||= this.report(sessionId, watch, {
        kind: 'retrying',
        stretchKey: watch.turnKey,
        lastSeen: body.text
      })
      return
    }
    this.recordActivity(watch, watch.tools.progressOwner(itemId, item.providerParentRef))
    watch.tools.observe(item, watch.activityAt)
    if (body.kind === 'approval' || body.kind === 'question') {
      if (body.resolution.state === 'pending') {
        watch.paused.add(itemId)
        clearChatWorkerModelWaitStalls(watch)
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
      (reported && watch.tools.running.get(reported.itemId) !== reported)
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
    if (watch.attention || watch.paused.size > 0) {
      return this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
    }
    if (watch.seeding) {
      const retry = watch.retrySeed
      watch.retrySeed = undefined
      retry?.()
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
    if (tool && watch.reportedStretchKey === stretchKey) {
      watch.reportedTool = tool
      return
    }
    const reported = watch.reportedStretchKey === stretchKey && watch.clearStalls.size > 0
    if (!reported) {
      clearChatWorkerModelWaitStalls(watch)
    }
    const sent = this.report(
      sessionId,
      watch,
      {
        kind: tool ? 'tool-quiet' : 'waiting',
        stretchKey,
        waitedMs: waited,
        ...(tool ? { toolName: tool.name } : { lastSeen: watch.lastRetry }),
        onStallRecorded: (clear) => watch.clearStalls.add(clear)
      },
      reported
    )
    if (sent) {
      watch.reportedStretchKey = stretchKey
    }
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    watch.reportedTool = tool
    if (!tool || !sent) {
      this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
    }
  }

  private report(
    sessionId: string,
    watch: Watch,
    notice: Omit<WorkerModelWaitNotice, 'from'>,
    reported = false
  ): boolean {
    const result = reportChatWorkerModelWait(this.deps, sessionId, watch, notice, reported)
    if (result === 'end') {
      this.end(sessionId)
      return false
    }
    return result
  }
}
