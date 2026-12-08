import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import type { ChatWatchItemState } from './chat-worker-model-wait-items'
import { reportWorkerModelWait, type WorkerModelWaitNotice } from './worker-model-wait-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'
import {
  evaluateCommandDeadline,
  resolveCommandDeadlineBatch,
  type CommandDeadlineBatchSummary
} from './worker-command-deadline-owner'
import type { WorkerWaitClassification } from './worker-command-deadline-policy'

export const CHAT_HOLD_RECHECK_MS = 5 * 60_000

export type ChatWaitTimer = (run: () => void, delayMs: number) => () => void

export const unrefChatWaitTimer: ChatWaitTimer = (run, delayMs) => {
  const timer = setTimeout(run, delayMs)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export type ChatWatchState = ChatWatchItemState &
  ChatWorkerModelWaitReportState & {
    sleptAtStart: number
    attention: boolean
    firstDeadlines: Map<string, { at: number; sleptAt: number }>
    completedWaits: Set<string>
    cancelTimer?: () => void
    unsubscribe: () => void
  }

export function createChatWatchState(input: {
  sessionId: string
  agent?: string
  readSessionAgent?: (sessionId: string) => string | undefined
  startedAt: number
  sleptAtStart: number
  end: () => void
}): ChatWatchState {
  return {
    agent:
      input.agent ??
      input.readSessionAgent?.(input.sessionId) ??
      getStructuredAgentSessionHost()?.deps.store.getRecord(input.sessionId)?.provider,
    turnKey: `${input.sessionId}:${input.startedAt}`,
    activityAt: input.startedAt,
    sleptAtStart: input.sleptAtStart,
    tools: new Map(),
    backgroundTasks: new Map(),
    paused: new Set(),
    pausedMs: 0,
    attention: false,
    seeding: false,
    retried: false,
    stopSuppressed: false,
    firstDeadlines: new Map(),
    completedWaits: new Set(),
    clearStalls: new Set(),
    end: input.end,
    unsubscribe: () => {}
  }
}

export function computeWatchRemainingDelayMs(input: {
  classification: Exclude<WorkerWaitClassification, { kind: 'none' }>
  awakeElapsedMs: number
  sleptNowMs: number
  now: number
  firstDeadline?: { at: number; sleptAt: number }
}): number {
  if (input.classification.kind === 'model') {
    return Math.max(0, input.classification.thresholdMs - input.awakeElapsedMs)
  }
  if (input.firstDeadline) {
    const sleptSince = Math.max(0, input.sleptNowMs - input.firstDeadline.sleptAt)
    const awakeSince = Math.max(0, input.now - input.firstDeadline.at - sleptSince)
    return Math.max(0, input.classification.deadlineMs - awakeSince)
  }
  return Math.max(0, input.classification.deadlineMs - input.awakeElapsedMs)
}

export type ChatWorkerModelWaitDeps = WorkerTurnStopReportDeps & {
  isWaitingForQuestion?: (dispatchId: string) => boolean
  /** Provider name for a chat session (for example `'antigravity'`, `'claude'`, `'codex'`). */
  readSessionAgent?: (sessionId: string) => string | undefined
}

export type ChatWorkerModelWaitReportState = {
  clearStalls: Set<() => void>
  stopSuppressed: boolean
  end: () => void
}

export function clearChatWorkerModelWaitStalls(state: ChatWorkerModelWaitReportState): void {
  for (const clear of state.clearStalls) {
    clear()
  }
  state.clearStalls.clear()
}

export function reportChatWorkerModelWait(
  deps: ChatWorkerModelWaitDeps,
  sessionId: string,
  state: ChatWorkerModelWaitReportState,
  notice: Omit<WorkerModelWaitNotice, 'from'>
): boolean {
  if (state.stopSuppressed) {
    return false
  }
  try {
    const db = deps.getDb()
    const owners = db ? chatWorkerDispatches(sessionId, db) : []
    if (!db || owners.length === 0) {
      state.end()
      return false
    }
    const paused =
      notice.kind === 'command-wait' &&
      owners.some(
        ({ dispatch }) =>
          deps.isWaitingForMail(`dispatch:${dispatch.id}`) ||
          deps.isWaitingForQuestion?.(dispatch.id)
      )
    let sent = true
    let stopping = 0
    for (const { dispatch, from } of owners) {
      const result = reportWorkerModelWait(
        db,
        { kind: 'local', dispatch },
        { ...notice, from },
        deps,
        paused
      )
      if (result === 'stopping') {
        stopping++
      } else {
        sent &&= result
      }
    }
    state.stopSuppressed = stopping === owners.length
    return sent && !state.stopSuppressed
  } catch (error) {
    console.warn('[orchestration] chat model-wait report failed', sessionId, error)
    return false
  }
}

export function handleChatCommandDeadlineOutcome(input: {
  isCurrent: () => boolean
  currentClassification: () => WorkerWaitClassification
  watch: ChatWatchState
  waitKey: string
  arm: (delayMs: number) => void
}): {
  onHeld: () => void
  isStillValid: () => boolean
  onSettled: (summary: CommandDeadlineBatchSummary) => void
  onError: (error: unknown) => void
} {
  return {
    onHeld: () => input.arm(CHAT_HOLD_RECHECK_MS),
    isStillValid: () => {
      if (!input.isCurrent()) {
        return false
      }
      const current = input.currentClassification()
      return current.kind === 'command' && current.waitKey === input.waitKey
    },
    onSettled: ({ minRemainingMs, firstDeadline }) => {
      if (!input.isCurrent()) {
        return
      }
      const current = input.currentClassification()
      if (current.kind !== 'command' || current.waitKey !== input.waitKey) {
        return
      }
      if (firstDeadline) {
        input.watch.firstDeadlines.set(input.waitKey, firstDeadline)
      }
      if (minRemainingMs !== undefined) {
        input.arm(minRemainingMs)
      } else {
        input.watch.completedWaits.add(input.waitKey)
      }
    },
    onError: (error) => {
      console.warn('[orchestration] chat command deadline failed', error)
      if (input.isCurrent()) {
        input.arm(CHAT_HOLD_RECHECK_MS)
      }
    }
  }
}

export function fireChatCommandDeadline(input: {
  deps: ChatWorkerModelWaitDeps
  sessionId: string
  state: ChatWorkerModelWaitReportState
  classification: Extract<WorkerWaitClassification, { kind: 'command' }>
  awakeElapsedMs: number
  sleptNowMs: number
  firstDeadline?: { at: number; sleptAt: number }
  now: number
  lastOutput?: string
  isStillValid?: () => boolean
  onHeld: () => void
  onSettled: (summary: CommandDeadlineBatchSummary) => void
  onError: (error: unknown) => void
}): void {
  try {
    const db = input.deps.getDb()
    const owners = db ? chatWorkerDispatches(input.sessionId, db) : []
    if (!db || owners.length === 0) {
      input.state.end()
      return
    }
    if (owners.every(({ dispatch }) => db.isWorkerStopRequested(dispatch.id))) {
      input.state.stopSuppressed = true
      return
    }
    const held = owners.some(
      ({ dispatch }) =>
        input.deps.isWaitingForMail(`dispatch:${dispatch.id}`) ||
        input.deps.isWaitingForQuestion?.(dispatch.id)
    )
    if (held) {
      input.onHeld()
      return
    }
    const commands = input.classification.commands.map((c) => c.label ?? c.id)
    const results = owners
      .filter(({ dispatch }) => !db.isWorkerStopRequested(dispatch.id))
      .map(({ dispatch, from }) =>
        evaluateCommandDeadline({
          db,
          target: { kind: 'local', dispatch },
          from,
          waitKey: input.classification.waitKey,
          turn: 'open',
          commands,
          waitStartedAt: input.classification.waitStartedAt,
          deadlineMs: input.classification.deadlineMs,
          awakeElapsedMs: input.awakeElapsedMs,
          sleptNowMs: input.sleptNowMs,
          firstDeadline: input.firstDeadline,
          now: input.now,
          lastOutput: input.lastOutput,
          reportMissingOutput: true,
          isStillValid: input.isStillValid,
          deps: input.deps
        })
      )
    resolveCommandDeadlineBatch(results, input.onSettled, input.onError)
  } catch (error) {
    input.onError(error)
  }
}
