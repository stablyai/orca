import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { hostJournal, type ChatModelWaitJournal } from './chat-model-wait-journal'
import {
  createChatWatch,
  handleChatCommandElapsed,
  nextChatOpenTurnAction,
  recordRunningChatTool,
  trackChatBgTasks,
  type ChatWatch as Watch
} from './chat-worker-command-deadline'
import {
  clearChatWorkerModelWaitStalls,
  reportChatWorkerModelWait,
  type ChatWorkerModelWaitDeps
} from './chat-worker-model-wait-report'
import { WORKER_MODEL_WAIT_MS } from './worker-model-wait-report'

export type { ChatModelWaitJournal } from './chat-model-wait-journal'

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
    const existing = this.watches.get(sessionId)
    if (status === 'attention') {
      if (existing && !existing.attention) {
        existing.attention = true
        clearChatWorkerModelWaitStalls(existing)
        this.schedule(sessionId, existing)
      }
      return
    }
    if (status !== 'working') {
      this.end(sessionId)
      return
    }
    if (existing) {
      if (existing.attention) {
        existing.attention = false
        if (existing.tools.size === 0) {
          this.recordActivity(existing)
        }
        this.schedule(sessionId, existing)
      }
      return
    }
    const db = this.deps.getDb()
    if (!db || chatWorkerDispatches(sessionId, db).length === 0) {
      return
    }
    const watch = createChatWatch(this.deps, sessionId, this.now(), () => this.end(sessionId))
    this.watches.set(sessionId, watch)
    const unsubscribe = this.journal.observe(
      sessionId,
      (items, removed) => this.changed(sessionId, watch, items, removed),
      (state) => {
        if (state === 'ended') {
          this.end(sessionId)
        } else {
          watch.seeding = false
          this.schedule(sessionId, watch)
        }
      }
    )
    if (this.watches.get(sessionId) !== watch) {
      unsubscribe()
      return
    }
    watch.unsubscribe = unsubscribe
    this.schedule(sessionId, watch)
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
      watch.cancelTimer?.()
      watch.unsubscribe()
    }
  }

  private recordActivity(watch: Watch, workContinued = false): void {
    watch.activityAt = this.now()
    watch.lastRetry = undefined
    watch.quietReported = false
    watch.stopSuppressed &&= !workContinued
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
    const hadTools = watch.tools.size > 0
    if (!items) {
      watch.seeding = true
      watch.turnItemId = watch.pausedAt = watch.commandStretch = undefined
      watch.turnKey = `${sessionId}:${this.now()}`
      watch.retried = watch.stopSuppressed = false
      watch.tools.clear()
      watch.bgTasks.clear()
      watch.paused.clear()
      this.recordActivity(watch)
    } else {
      for (const item of items) {
        const turn = readAgentJournalTurn(item.body)
        if (!turn || !isRootAgentJournalItem(item)) {
          continue
        }
        if (turn.state === 'running' && item.itemId !== watch.turnItemId) {
          watch.turnItemId = item.itemId
          watch.turnKey = `${sessionId}:${item.itemId}`
          watch.tools.clear()
          watch.commandStretch = undefined
          watch.retried = false
          watch.stopSuppressed = false
          this.recordActivity(watch)
        } else if (turn.state !== 'running' && item.itemId === watch.turnItemId) {
          watch.turnItemId = undefined
          watch.tools.clear()
          this.recordActivity(watch)
        }
      }
      items.forEach((item) => this.classify(sessionId, watch, item))
      for (const id of removed ?? []) {
        watch.paused.delete(id)
        if (id === watch.turnItemId) {
          watch.turnItemId = undefined
          watch.tools.clear()
        }
        if (watch.tools.delete(id) || watch.tools.size === 0) {
          this.recordActivity(watch)
        }
      }
    }
    if (hadTools && watch.tools.size === 0) {
      this.cancelTimer(watch)
    }
    this.schedule(sessionId, watch)
  }

  private classify(sessionId: string, watch: Watch, item: AgentJournalRenderItem): void {
    const { body, itemId, turnScope, agentId } = item
    const inTurn = turnScope?.kind !== 'turn' || turnScope.turnItemId === watch.turnItemId
    if (inTurn && (body.kind !== 'tool-call' || body.state !== 'running')) {
      watch.tools.delete(itemId)
    }
    if (body.kind === 'approval' || body.kind === 'question') {
      if (body.resolution.state !== 'pending') {
        watch.paused.delete(itemId)
      } else if (inTurn) {
        watch.paused.add(itemId)
      }
      if (inTurn && watch.tools.size === 0) {
        this.recordActivity(watch)
      }
      return
    }
    if (!isRootAgentJournalItem(item)) {
      // A Codex wait can make progress in another turn, but only through a helper it names.
      for (const tool of watch.tools.values()) {
        if (
          (inTurn && tool.name !== 'wait_agent') ||
          (agentId && tool.waitingFor?.includes(agentId))
        ) {
          this.recordActivity(watch, true)
          return
        }
      }
      if (inTurn && watch.tools.size === 0) {
        this.recordActivity(watch)
      }
      return
    }
    trackChatBgTasks(watch, item, this.now())
    if (!inTurn) {
      return
    }
    if (body.kind === 'status' && body.failure?.kind === 'providerRetrying') {
      watch.lastRetry = body.text
      watch.retried ||= reportChatWorkerModelWait(this.deps, sessionId, watch, {
        kind: 'retrying',
        stretchKey: watch.turnKey,
        lastSeen: body.text
      })
      return
    }
    if (body.kind === 'tool-call' && body.state === 'running') {
      recordRunningChatTool(watch, item, this.now())
      this.recordActivity(watch, true)
      return
    }
    this.recordActivity(watch, body.kind === 'message' && body.role === 'assistant')
  }

  private cancelTimer(watch: Watch): void {
    watch.cancelTimer?.()
    watch.cancelTimer = undefined
    watch.armedKey = undefined
  }

  private schedule(sessionId: string, watch: Watch): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    if (watch.attention || watch.paused.size > 0) {
      watch.pausedAt ??= this.now()
    } else if (watch.pausedAt !== undefined) {
      watch.activityAt += this.now() - Math.max(watch.pausedAt, watch.activityAt)
      watch.pausedAt = undefined
    }
    const action = nextChatOpenTurnAction(watch, this.now())
    if (watch.armedKey && watch.armedKey !== action?.key) {
      this.cancelTimer(watch)
    }
    if (watch.seeding || watch.pausedAt !== undefined || !action) {
      this.cancelTimer(watch)
      return
    }
    if (!watch.cancelTimer) {
      watch.armedKey = action.key
      this.arm(sessionId, watch, action.delayMs)
    }
  }

  private arm(sessionId: string, watch: Watch, delayMs: number): void {
    watch.cancelTimer?.()
    watch.cancelTimer = this.setTimer(() => {
      watch.cancelTimer = undefined
      this.elapsed(sessionId, watch)
    }, delayMs)
  }

  private elapsed(sessionId: string, watch: Watch): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    const now = this.now()
    const action = nextChatOpenTurnAction(watch, now)
    if (!action) {
      return
    }
    if (action.delayMs > 0) {
      this.arm(sessionId, watch, action.delayMs)
      return
    }
    if (action.kind === 'command') {
      handleChatCommandElapsed(
        this.deps,
        sessionId,
        watch,
        action.command,
        now,
        () => this.watches.get(sessionId) === watch,
        (delayMs) => this.arm(sessionId, watch, delayMs)
      )
      return
    }
    clearChatWorkerModelWaitStalls(watch)
    const sent = reportChatWorkerModelWait(this.deps, sessionId, watch, {
      kind: action.kind === 'tool-quiet' ? 'tool-quiet' : 'waiting',
      stretchKey: `${watch.turnKey}:${watch.activityAt}`,
      waitedMs: now - watch.activityAt,
      ...(action.kind === 'tool-quiet'
        ? { toolName: action.toolName }
        : { lastSeen: watch.lastRetry }),
      onStallRecorded: (clear) => watch.clearStalls.add(clear)
    })
    watch.quietReported = action.kind === 'tool-quiet' && sent
    if (this.watches.get(sessionId) === watch && !watch.stopSuppressed) {
      if (watch.quietReported) {
        this.schedule(sessionId, watch)
      } else {
        this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
      }
    }
  }
}
