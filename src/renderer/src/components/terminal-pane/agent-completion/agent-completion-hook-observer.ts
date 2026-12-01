import { isRecognizedAgentType } from '../../../../../shared/agent-status/process/agent-process-recognition'
import {
  isQuietTaskWakeup,
  leadWorksPastStampedEnd
} from '../../../../../shared/agent-status/lifecycle/main-agent-status'
import type {
  AgentCompletionCoordinatorOptions,
  AgentCompletionStatusSnapshot
} from './agent-completion-coordinator-types'
import type { LastCompletionIdentity } from './agent-completion-identity-store'
import { recordAgentFinishDropped } from '@/attention/agent-finish-drop-breadcrumb'

type HookObserverState = {
  workingStatusObserved: boolean
  requiresFreshWorking: boolean
  currentTurn: number
  lastCompletionIdentity: LastCompletionIdentity | null
  lastAttentionToken: string | null
  lastCompletionSource: 'hook' | 'title' | 'process-exit' | null
  lastCompletedTurn: number | null
  lastCompletionAt: number
  pendingHookDoneTimer: ReturnType<typeof setTimeout> | null
  pendingHookDonePayload: AgentCompletionStatusSnapshot | null
}

type HookObserverOptions = {
  options: AgentCompletionCoordinatorOptions
  state: HookObserverState
  establishAgentEvidence: () => void
  recordPaneActivity: () => void
  clearPendingHookDone: () => void
  clearPendingAuthAttention: () => void
  dispatchAttention: (payload: AgentCompletionStatusSnapshot) => void
  dispatchCompletion: (source: 'hook', title: string, override?: Record<string, unknown>) => boolean
  scheduleHookDoneCompletion: (title: string, payload: AgentCompletionStatusSnapshot) => void
  doneShouldUseQuietWindow: (payload: AgentCompletionStatusSnapshot) => boolean
  hookCompletionIdentity: (payload: AgentCompletionStatusSnapshot) => string | null
  hookCompletionAgentIdentity: (payload: AgentCompletionStatusSnapshot) => string | null
  completionIdentityFor: (state: string, agentType: string | undefined, timestamp: number) => string
  openStampedTail: (timestamp: number) => boolean
  rememberHandledTurnCompletedAt: (timestamp: number) => void
  turnCompletedAtAlreadyHandled: (timestamp: number) => boolean
  consumePendingStampedTailForAgent: (agent: string | null, identity: string | null) => boolean
  consumeStampedTailForCurrentCoordinator: (timestamp: number) => void
  clearOriginStampedTail: () => void
  retirePreviousTurnCompletion: () => void
  recordWorkingBoundary: (timestamp: number | undefined) => void
  dropPendingTitle: () => void
}

function isFiniteTurnCompletedAt(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isAttentionHookState(state: AgentCompletionStatusSnapshot['state']): boolean {
  return state === 'waiting' || state === 'blocked'
}

export function createAgentCompletionHookObserver({
  options,
  state,
  establishAgentEvidence,
  recordPaneActivity,
  clearPendingHookDone,
  clearPendingAuthAttention,
  dispatchAttention,
  dispatchCompletion,
  scheduleHookDoneCompletion,
  doneShouldUseQuietWindow,
  hookCompletionIdentity,
  hookCompletionAgentIdentity,
  completionIdentityFor,
  openStampedTail,
  rememberHandledTurnCompletedAt,
  turnCompletedAtAlreadyHandled,
  consumePendingStampedTailForAgent,
  consumeStampedTailForCurrentCoordinator,
  clearOriginStampedTail,
  retirePreviousTurnCompletion,
  recordWorkingBoundary,
  dropPendingTitle
}: HookObserverOptions) {
  // Still live work (a quiet wakeup, or a new turn carrying the last one's end): its own end is a later stamp.
  function openQuietWakeupTurn(): void {
    state.workingStatusObserved = true
    if (state.lastCompletedTurn === state.currentTurn) {
      state.currentTurn += 1
    }
  }

  function observeHookStatus(payload: AgentCompletionStatusSnapshot): void {
    recordPaneActivity()
    if (isRecognizedAgentType(payload.agentType)) {
      establishAgentEvidence()
    }
    if (!isAttentionHookState(payload.state)) {
      clearPendingAuthAttention()
    }
    if (payload.state === 'working') {
      const turnCompletedAt = isFiniteTurnCompletedAt(payload.turnCompletedAt)
        ? payload.turnCompletedAt
        : undefined
      if (turnCompletedAt !== undefined) {
        const alreadyHandled = openStampedTail(turnCompletedAt)
        if (
          state.workingStatusObserved &&
          !alreadyHandled &&
          state.lastCompletionIdentity?.lastTurnCompletedAtNotified !== turnCompletedAt
        ) {
          const completionSnapshot = {
            ...payload,
            state: 'done' as const,
            stateStartedAt: turnCompletedAt,
            turnCompletedAt
          }
          const identity: LastCompletionIdentity = {
            source: 'hook',
            identity: completionIdentityFor('done', payload.agentType, turnCompletedAt),
            agentIdentity: hookCompletionAgentIdentity(payload),
            lastTurnCompletedAtNotified: turnCompletedAt
          }
          if (
            dispatchCompletion('hook', payload.agentType ?? options.paneKey, {
              notifyWithoutLifecycle: true,
              agentStatus: completionSnapshot,
              completionIdentity: identity
            })
          ) {
            state.lastCompletionIdentity = identity
          }
        } else if (!state.workingStatusObserved) {
          rememberHandledTurnCompletedAt(turnCompletedAt)
        }
        if (isQuietTaskWakeup(payload) || leadWorksPastStampedEnd(payload)) {
          openQuietWakeupTurn()
        }
        options.dispatchHookLifecycle?.(payload)
        return
      }
      // The agent waking itself for a finished background task is not a turn the person started.
      if (isQuietTaskWakeup(payload)) {
        openQuietWakeupTurn()
        options.dispatchHookLifecycle?.(payload)
        return
      }
      clearOriginStampedTail()
      // Why: agent-only matching against the last turn's receipt would swallow this turn's exit or Done.
      retirePreviousTurnCompletion()
      recordWorkingBoundary(payload.stateStartedAt)
      clearPendingHookDone()
      state.workingStatusObserved = true
      state.requiresFreshWorking = false
      state.lastCompletionIdentity = null
      state.lastAttentionToken = null
      state.currentTurn += 1
      dropPendingTitle()
      options.dispatchHookLifecycle?.(payload)
      return
    }
    if (isAttentionHookState(payload.state)) {
      clearPendingHookDone()
      dispatchAttention(payload)
      return
    }
    if (payload.state === 'done' && payload.sessionBoundary === true) {
      return
    }
    if (payload.state !== 'done') {
      return
    }
    const identity = hookCompletionIdentity(payload)
    const turnCompletedAt = isFiniteTurnCompletedAt(payload.turnCompletedAt)
      ? payload.turnCompletedAt
      : undefined
    // Nor is its end; a person's prompt reaching that turn later restates the row and announces it then.
    if (turnCompletedAt === undefined && isQuietTaskWakeup(payload)) {
      // Only this wakeup's own end, queued before its prompt event said what it was; the person's stays queued.
      if (
        state.pendingHookDonePayload?.mainAgent?.stateStartedAt ===
        payload.mainAgent?.stateStartedAt
      ) {
        clearPendingHookDone()
        if (identity && state.lastCompletionIdentity?.identity === identity) {
          state.lastCompletionIdentity = null
        }
      }
      options.dispatchHookLifecycle?.(payload)
      return
    }
    if (
      turnCompletedAt === undefined &&
      consumePendingStampedTailForAgent(hookCompletionAgentIdentity(payload), identity)
    ) {
      state.lastCompletionIdentity = identity
        ? { source: 'hook', identity, agentIdentity: hookCompletionAgentIdentity(payload) }
        : null
      options.dispatchHookLifecycle?.(payload)
      return
    }
    if (
      turnCompletedAt !== undefined &&
      (turnCompletedAtAlreadyHandled(turnCompletedAt) ||
        state.lastCompletionIdentity?.lastTurnCompletedAtNotified === turnCompletedAt ||
        state.lastCompletedTurn === state.currentTurn)
    ) {
      if (
        state.lastCompletionSource === 'hook' &&
        identity !== state.lastCompletionIdentity?.identity &&
        !turnCompletedAtAlreadyHandled(turnCompletedAt) &&
        state.lastCompletionIdentity?.lastTurnCompletedAtNotified !== turnCompletedAt
      ) {
        // An earlier, different hook end used up this turn and no working state followed, so this
        // new end is swallowed. Revisions of the announced end and title or exit announcements are
        // not drops.
        recordAgentFinishDropped('turn-end-not-counted', { paneKey: options.paneKey })
      }
      consumeStampedTailForCurrentCoordinator(turnCompletedAt)
      options.dispatchHookLifecycle?.(payload)
      return
    }
    if (
      identity &&
      state.lastCompletionIdentity?.source === 'hook' &&
      identity === state.lastCompletionIdentity.identity
    ) {
      if (state.pendingHookDoneTimer !== null) {
        scheduleHookDoneCompletion(payload.agentType ?? options.paneKey, payload)
      }
      return
    }
    if (
      !state.workingStatusObserved &&
      state.lastCompletionSource === 'hook' &&
      state.lastCompletedTurn === state.currentTurn &&
      // Why: a new host turn-end stamp is a real end even right after a banner; replays restate it.
      (Date.now() - state.lastCompletionAt >= 1_000 || payload.turnEndedAt !== undefined)
    ) {
      state.currentTurn += 1
    }
    state.lastCompletionIdentity = identity
      ? { source: 'hook', identity, agentIdentity: hookCompletionAgentIdentity(payload) }
      : null
    if (doneShouldUseQuietWindow(payload)) {
      scheduleHookDoneCompletion(payload.agentType ?? options.paneKey, payload)
      return
    }
    dispatchCompletion('hook', payload.agentType ?? options.paneKey, {
      agentStatus: payload,
      ...(state.lastCompletionIdentity ? { completionIdentity: state.lastCompletionIdentity } : {})
    })
  }

  return {
    observeHookStatus,
    seedHookStatus: (payload: AgentCompletionStatusSnapshot) => {
      const { turnCompletedAt, ...unstampedPayload } = payload
      if (isFiniteTurnCompletedAt(turnCompletedAt)) {
        rememberHandledTurnCompletedAt(turnCompletedAt)
      }
      observeHookStatus(unstampedPayload)
    }
  }
}
