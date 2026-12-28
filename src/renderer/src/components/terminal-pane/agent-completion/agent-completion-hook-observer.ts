import { isRecognizedAgentType } from '../../../../../shared/agent-status/process/agent-process-recognition'
import type {
  AgentCompletionCoordinatorOptions,
  AgentCompletionStatusSnapshot
} from './agent-completion-coordinator-types'
import type { LastCompletionIdentity } from './agent-completion-identity-store'
import { recordAgentFinishDropped } from '@/attention/agent-finish-drop-breadcrumb'
import { hookCompletionTitle } from './agent-completion-hook-title'
import { sameCompletionIdentity } from './agent-completion-hook-end'
import { isFiniteNumber } from '#shared/validation/finite-number'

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
}

type HookObserverOptions = {
  options: AgentCompletionCoordinatorOptions
  state: HookObserverState
  establishAgentEvidence: () => void
  recordPaneActivity: () => void
  clearPendingHookDone: () => void
  leaveQuietAttention: () => void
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

function isAttentionHookState(state: AgentCompletionStatusSnapshot['state']): boolean {
  return state === 'waiting' || state === 'blocked'
}

export function createAgentCompletionHookObserver({
  options,
  state,
  establishAgentEvidence,
  recordPaneActivity,
  clearPendingHookDone,
  leaveQuietAttention,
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
  function releasedFailure(row: AgentCompletionStatusSnapshot): boolean {
    const lead = row.mainAgent
    return (
      lead?.outcome === 'failure' &&
      turnCompletedAtAlreadyHandled(row.turnCompletedAt ?? row.turnEndedAt ?? lead.stateStartedAt)
    )
  }

  function observeHookStatus(payload: AgentCompletionStatusSnapshot): void {
    recordPaneActivity()
    if (isRecognizedAgentType(payload.agentType)) {
      establishAgentEvidence()
    }
    if (!isAttentionHookState(payload.state)) {
      leaveQuietAttention()
    }
    if (payload.switchAlertAt !== undefined || releasedFailure(payload)) {
      options.dispatchHookLifecycle?.(payload)
      return
    }
    if (payload.state === 'working') {
      const turnCompletedAt = isFiniteNumber(payload.turnCompletedAt)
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
            dispatchCompletion('hook', hookCompletionTitle(options, payload), {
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
    const turnCompletedAt = isFiniteNumber(payload.turnCompletedAt)
      ? payload.turnCompletedAt
      : undefined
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
        !sameCompletionIdentity(identity, state.lastCompletionIdentity?.identity) &&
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
      state.lastCompletionIdentity?.source === 'hook' &&
      sameCompletionIdentity(identity, state.lastCompletionIdentity.identity)
    ) {
      if (state.pendingHookDoneTimer !== null) {
        scheduleHookDoneCompletion(hookCompletionTitle(options, payload), payload)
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
      scheduleHookDoneCompletion(hookCompletionTitle(options, payload), payload)
      return
    }
    dispatchCompletion('hook', hookCompletionTitle(options, payload), {
      agentStatus: payload,
      ...(state.lastCompletionIdentity ? { completionIdentity: state.lastCompletionIdentity } : {})
    })
  }

  return {
    observeHookStatus,
    seedHookStatus: (payload: AgentCompletionStatusSnapshot) => {
      const { turnCompletedAt, ...unstampedPayload } = payload
      if (isFiniteNumber(turnCompletedAt) && payload.switchAlertAt === undefined) {
        rememberHandledTurnCompletedAt(turnCompletedAt)
      }
      // A parked mirror already alerted on release. Keep the stamp without replaying a synthetic done.
      if (!payload.switchFailure) {
        observeHookStatus(unstampedPayload)
      }
    }
  }
}
