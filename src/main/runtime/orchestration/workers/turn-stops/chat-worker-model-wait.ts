import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { hostJournal, type ChatModelWaitJournal } from './chat-model-wait-journal'
import { applyChatWatchJournalBatch, classifyChatWatchWait } from './chat-worker-model-wait-items'
import {
  clearChatWorkerModelWaitStalls,
  computeWatchRemainingDelayMs,
  createChatWatchState,
  fireChatCommandDeadline,
  handleChatCommandDeadlineOutcome,
  reportChatWorkerModelWait,
  unrefChatWaitTimer,
  type ChatWaitTimer,
  type ChatWatchState,
  type ChatWorkerModelWaitDeps
} from './chat-worker-model-wait-report'
import {
  MAX_TIMER_DELAY_MS,
  SilenceSleepTracker,
  WORKER_MODEL_WAIT_MS,
  type SilenceSleepSubscription
} from './worker-command-deadline-policy'

export type { ChatModelWaitJournal } from './chat-model-wait-journal'

export class ChatWorkerModelWait {
  private readonly watches = new Map<string, ChatWatchState>()
  private readonly sleepTracker: SilenceSleepTracker

  constructor(
    private readonly deps: ChatWorkerModelWaitDeps,
    private readonly journal: ChatModelWaitJournal = hostJournal,
    private readonly setTimer: ChatWaitTimer = unrefChatWaitTimer,
    private readonly now: () => number = Date.now,
    subscribePower?: SilenceSleepSubscription
  ) {
    this.sleepTracker = new SilenceSleepTracker(
      this.now,
      () => this.rescheduleAll(),
      subscribePower
    )
  }

  /** A chat's working edge starts its watch, if a worker Dispatch is open on it; an idle edge ends
   *  it. An attention edge (a prompt waiting on a person) keeps it: the prompt row pauses it. */
  observe(
    sessionId: string,
    status: 'working' | 'attention' | 'idle' | null,
    agent?: string
  ): void {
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
      if (agent !== undefined) {
        existing.agent = agent
      }
      if (existing.attention) {
        existing.attention = false
        if (classifyChatWatchWait(existing).kind === 'model') {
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
    this.sleepTracker.activate()
    const startedAt = this.now()
    const watch = createChatWatchState({
      sessionId,
      agent,
      readSessionAgent: this.deps.readSessionAgent,
      startedAt,
      sleptAtStart: this.sleepTracker.sleptMs(startedAt),
      end: () => this.end(sessionId)
    })
    this.watches.set(sessionId, watch)
    const unsubscribe = this.journal.observe(
      sessionId,
      (items, removed) => this.changed(sessionId, watch, items, removed),
      (state) => {
        if (state === 'ended') {
          this.end(sessionId)
        } else {
          watch.seeding = false
          if (watch.seededActivityAt !== undefined) {
            watch.activityAt = watch.seededActivityAt
            watch.seededActivityAt = undefined
            watch.sleptAtStart = this.sleepTracker.sleptMs(this.now())
            watch.pausedMs = 0
          }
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
    this.sleepTracker.deactivate()
  }

  /** The chat's work is settled: its watch ends whatever edge comes next. */
  end(sessionId: string): void {
    const watch = this.watches.get(sessionId)
    if (watch) {
      this.watches.delete(sessionId)
      clearChatWorkerModelWaitStalls(watch)
      watch.cancelTimer?.()
      watch.unsubscribe()
      if (this.watches.size === 0) {
        this.sleepTracker.deactivate()
      }
    }
  }

  private recordActivity(watch: ChatWatchState, workContinued = false, at = this.now()): void {
    watch.activityAt = at
    watch.sleptAtStart = this.sleepTracker.sleptMs(at)
    watch.pausedMs = 0
    watch.lastRetry = undefined
    watch.stopSuppressed &&= !workContinued
    clearChatWorkerModelWaitStalls(watch)
  }

  private awakeElapsed(watch: ChatWatchState, now = this.now()): number {
    const slept = Math.max(0, this.sleepTracker.sleptMs(now) - watch.sleptAtStart)
    return Math.max(0, now - watch.activityAt - slept - watch.pausedMs)
  }

  private rescheduleAll(): void {
    for (const [sessionId, watch] of this.watches) {
      watch.cancelTimer?.()
      watch.cancelTimer = undefined
      this.schedule(sessionId, watch)
    }
  }

  private changed(
    sessionId: string,
    watch: ChatWatchState,
    items: readonly AgentJournalRenderItem[] | null,
    removed?: readonly string[]
  ): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    const before = classifyChatWatchWait(watch)
    applyChatWatchJournalBatch(sessionId, watch, items, removed, {
      now: this.now,
      recordActivity: (workContinued, at) => this.recordActivity(watch, workContinued, at),
      reportRetry: (stretchKey, text) =>
        reportChatWorkerModelWait(this.deps, sessionId, watch, {
          kind: 'retrying',
          stretchKey,
          lastSeen: text
        })
    })
    const after = classifyChatWatchWait(watch)
    if (
      before.kind !== after.kind ||
      (before.kind === 'command' && after.kind === 'command' && before.waitKey !== after.waitKey) ||
      (before.kind === 'command' &&
        after.kind === 'command' &&
        before.deadlineMs !== after.deadlineMs)
    ) {
      watch.cancelTimer?.()
      watch.cancelTimer = undefined
    }
    this.schedule(sessionId, watch)
  }

  private schedule(sessionId: string, watch: ChatWatchState): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    const now = this.now()
    if (watch.attention || watch.paused.size > 0) {
      watch.pausedAt ??= now
    } else if (watch.pausedAt !== undefined) {
      watch.pausedMs += Math.max(0, now - Math.max(watch.pausedAt, watch.activityAt))
      watch.pausedAt = undefined
    }
    if (
      watch.seeding ||
      watch.pausedAt !== undefined ||
      watch.stopSuppressed ||
      this.sleepTracker.isSuspended()
    ) {
      watch.cancelTimer?.()
      watch.cancelTimer = undefined
      return
    }
    const classification = classifyChatWatchWait(watch)
    if (
      classification.kind === 'none' ||
      (classification.kind === 'command' && watch.completedWaits.has(classification.waitKey))
    ) {
      watch.cancelTimer?.()
      watch.cancelTimer = undefined
      return
    }
    if (!watch.cancelTimer) {
      this.arm(
        sessionId,
        watch,
        computeWatchRemainingDelayMs({
          classification,
          awakeElapsedMs: this.awakeElapsed(watch, now),
          sleptNowMs: this.sleepTracker.sleptMs(now),
          now,
          firstDeadline:
            classification.kind === 'command'
              ? watch.firstDeadlines.get(classification.waitKey)
              : undefined
        })
      )
    }
  }

  private arm(sessionId: string, watch: ChatWatchState, delayMs: number): void {
    watch.cancelTimer?.()
    watch.cancelTimer = this.setTimer(
      () => {
        watch.cancelTimer = undefined
        this.elapsed(sessionId, watch)
      },
      Math.min(MAX_TIMER_DELAY_MS, Math.max(0, delayMs))
    )
  }

  private elapsed(sessionId: string, watch: ChatWatchState): void {
    if (this.watches.get(sessionId) !== watch || this.sleepTracker.isSuspended()) {
      return
    }
    const now = this.now()
    const classification = classifyChatWatchWait(watch)
    if (classification.kind === 'none') {
      return
    }
    if (classification.kind === 'model') {
      const waited = this.awakeElapsed(watch, now)
      const remaining = classification.thresholdMs - waited
      if (remaining > 0) {
        this.arm(sessionId, watch, remaining)
        return
      }
      clearChatWorkerModelWaitStalls(watch)
      reportChatWorkerModelWait(this.deps, sessionId, watch, {
        kind: 'waiting',
        stretchKey: `${watch.turnKey}:${watch.activityAt}`,
        waitedMs: waited,
        lastSeen: watch.lastRetry,
        onStallRecorded: (clear) => watch.clearStalls.add(clear)
      })
      if (this.watches.get(sessionId) === watch && !watch.stopSuppressed) {
        this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
      }
      return
    }

    if (watch.completedWaits.has(classification.waitKey)) {
      return
    }
    const remaining = computeWatchRemainingDelayMs({
      classification,
      awakeElapsedMs: this.awakeElapsed(watch, now),
      sleptNowMs: this.sleepTracker.sleptMs(now),
      now,
      firstDeadline: watch.firstDeadlines.get(classification.waitKey)
    })
    if (remaining > 0) {
      this.arm(sessionId, watch, remaining)
      return
    }
    fireChatCommandDeadline({
      deps: this.deps,
      sessionId,
      state: watch,
      classification,
      awakeElapsedMs: this.awakeElapsed(watch, now),
      sleptNowMs: this.sleepTracker.sleptMs(now),
      firstDeadline: watch.firstDeadlines.get(classification.waitKey),
      now,
      lastOutput: watch.lastAssistantMessage,
      ...handleChatCommandDeadlineOutcome({
        isCurrent: () => this.watches.get(sessionId) === watch,
        currentClassification: () => classifyChatWatchWait(watch),
        watch,
        waitKey: classification.waitKey,
        arm: (delayMs) => this.arm(sessionId, watch, delayMs)
      })
    })
  }
}
