import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { hostJournal, type ChatModelWaitJournal } from './chat-model-wait-journal'
import {
  clearChatWorkerModelWaitStalls,
  reportChatWorkerModelWaitElapsed,
  type ChatWorkerModelWaitDeps
} from './chat-worker-model-wait-report'
import {
  applyModelWaitJournalChange,
  createModelWaitWatch,
  isWatchPassivelyResting,
  recordModelWaitActivity,
  type ChatWorkerModelWaitWatch
} from './chat-worker-model-wait-watch'
import { WORKER_MODEL_WAIT_MS, WORKER_QUIET_TOOL_WAIT_MS } from './worker-model-wait-report'

export type { ChatModelWaitJournal } from './chat-model-wait-journal'

type Timer = (run: () => void, delayMs: number) => () => void

const unrefTimer: Timer = (run, delayMs) => {
  const timer = setTimeout(run, delayMs)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export class ChatWorkerModelWait {
  private readonly watches = new Map<string, ChatWorkerModelWaitWatch>()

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
          recordModelWaitActivity(existing, this.now())
        }
        this.schedule(sessionId, existing)
      }
      return
    }
    const db = this.deps.getDb()
    if (!db || chatWorkerDispatches(sessionId, db).length === 0) {
      return
    }
    const watch = createModelWaitWatch(sessionId, this.now(), () => this.end(sessionId))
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

  private changed(
    sessionId: string,
    watch: ChatWorkerModelWaitWatch,
    items: readonly AgentJournalRenderItem[] | null,
    removed?: readonly string[]
  ): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    const hadTools = watch.tools.size > 0
    applyModelWaitJournalChange(this.deps, sessionId, watch, items, removed, this.now)
    if (hadTools && watch.tools.size === 0) {
      watch.cancelTimer?.()
      watch.cancelTimer = undefined
    }
    this.schedule(sessionId, watch)
  }

  private schedule(sessionId: string, watch: ChatWorkerModelWaitWatch): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    if (watch.attention || watch.paused.size > 0) {
      watch.pausedAt ??= this.now()
    } else if (watch.pausedAt !== undefined) {
      watch.activityAt += this.now() - Math.max(watch.pausedAt, watch.activityAt)
      watch.pausedAt = undefined
    }
    if (
      watch.seeding ||
      watch.pausedAt !== undefined ||
      isWatchPassivelyResting(this.deps, sessionId, watch)
    ) {
      watch.cancelTimer?.()
      watch.cancelTimer = undefined
    } else if (!watch.cancelTimer && !watch.quietReported && !watch.stopSuppressed) {
      const waited = this.now() - watch.activityAt
      this.arm(sessionId, watch, Math.max(0, this.waitLimit(watch) - waited))
    }
  }

  private waitLimit(watch: ChatWorkerModelWaitWatch): number {
    return watch.tools.size > 0 ? WORKER_QUIET_TOOL_WAIT_MS : WORKER_MODEL_WAIT_MS
  }

  private arm(sessionId: string, watch: ChatWorkerModelWaitWatch, delayMs: number): void {
    watch.cancelTimer?.()
    watch.cancelTimer = this.setTimer(() => {
      watch.cancelTimer = undefined
      this.elapsed(sessionId, watch)
    }, delayMs)
  }

  private elapsed(sessionId: string, watch: ChatWorkerModelWaitWatch): void {
    if (
      this.watches.get(sessionId) !== watch ||
      isWatchPassivelyResting(this.deps, sessionId, watch)
    ) {
      return
    }
    const waited = this.now() - watch.activityAt
    const remaining = this.waitLimit(watch) - waited
    if (remaining > 0) {
      this.arm(sessionId, watch, remaining)
      return
    }
    const tool = watch.tools.values().next().value
    reportChatWorkerModelWaitElapsed(this.deps, sessionId, watch, tool?.name, waited)
    if (this.watches.get(sessionId) === watch && !watch.quietReported && !watch.stopSuppressed) {
      this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
    }
  }
}
