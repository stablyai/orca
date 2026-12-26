import type { AgentStatus } from '../../../../../shared/agent-status/title/agent-title-core'
import type {
  AgentCompletionCoordinator,
  AgentCompletionCoordinatorOptions,
  AgentCompletionStatusSnapshot
} from './agent-completion-coordinator-types'
import { createAgentCompletionIdentityScope } from './agent-completion-identity-store'
import { createTitleCompletionClaim } from './agent-completion-title-claim'
import { createAgentCompletionProcessMonitor } from './agent-completion-process-monitor'
import { createPendingTitleController } from './agent-completion-pending-title'
import {
  createAgentCompletionNotificationController,
  type CompletionState
} from './agent-completion-notification-controller'
import { createAgentCompletionTitleObserver } from './agent-completion-title-observer'
import { createAgentCompletionHookObserver } from './agent-completion-hook-observer'
import { createAgentCompletionLifecycle } from './agent-completion-lifecycle'
import type { ProcessMonitorState } from './agent-completion-process-types'

type CompletionSource = 'hook' | 'title' | 'process-exit'

const COMPLETION_REPLAY_GUARD_MS = 1_000

export function createAgentCompletionCoordinator(
  options: AgentCompletionCoordinatorOptions
): AgentCompletionCoordinator {
  const identityScope = createAgentCompletionIdentityScope(options.paneKey, options.statusLane)
  let agentIdentityEstablished = false
  let hasAgentRunEvidence = false
  let lastTitleStatus: AgentStatus | null = null
  const completionState: CompletionState = {
    currentTurn: 0,
    workingStatusObserved: false,
    requiresFreshWorking: false,
    lastCompletionToken: null,
    lastCompletionAt: 0,
    lastCompletedTurn: null,
    lastCompletionSource: null,
    lastCompletionIdentity: null,
    lastAttentionToken: null,
    pendingHookDoneTimer: null,
    pendingHookDoneTitle: null,
    pendingHookDonePayload: null,
    lastHookCompletionPayload: null
  }
  // Why: output/title activity can arrive before async PTY bind; only re-arm cadence after bind starts process tracking.
  const processState: ProcessMonitorState = {
    disposed: false,
    inspectionInFlight: false,
    inspectionGeneration: 0,
    consecutiveInspectionErrors: 0,
    pollTrackingStarted: false,
    pollTimer: null,
    pollTimerTier: null,
    lastPaneActivityAt: null,
    lastPacingActivityAt: null,
    readDueSince: null,
    inputOnlyReadDue: false,
    unresolvedFollowUps: 0,
    idleShellUnproven: false,
    foregroundIsCommand: false,
    hasAgentRunEvidence: false,
    pendingProcessExit: null,
    lastForegroundAgent: null,
    processSession: 0
  }
  const titleClaim = createTitleCompletionClaim({
    options,
    state: completionState,
    processState,
    identityScope,
    titleAgentIdentity: (title) => titleObserver.titleCompletionAgentIdentity(title),
    dispatchTitle: (title) => titleObserver.dispatchTitle(title)
  })
  let processMonitor!: ReturnType<typeof createAgentCompletionProcessMonitor>
  let pendingTitle!: ReturnType<typeof createPendingTitleController>
  let notification!: ReturnType<typeof createAgentCompletionNotificationController>
  let titleObserver!: ReturnType<typeof createAgentCompletionTitleObserver>
  let hookObserver!: ReturnType<typeof createAgentCompletionHookObserver>
  let lifecycle!: ReturnType<typeof createAgentCompletionLifecycle>

  function establishAgentEvidence(): void {
    agentIdentityEstablished = true
    hasAgentRunEvidence = true
    processState.hasAgentRunEvidence = true
    processState.pendingProcessExit = null
    processMonitor?.scheduleNextPoll()
  }

  function clearAgentRunEvidence(): void {
    agentIdentityEstablished = false
    hasAgentRunEvidence = false
    completionState.workingStatusObserved = false
    processState.hasAgentRunEvidence = false
    processState.pendingProcessExit = null
    dropPendingTitle()
  }

  function clearPendingHookDone(): void {
    notification.clearPendingHookDone()
  }

  function dispatchCompletion(
    source: CompletionSource,
    title: string,
    override: Parameters<typeof notification.dispatchCompletion>[2] = {}
  ): boolean {
    return notification.dispatchCompletion(source, title, override)
  }

  function dispatchAttention(payload: AgentCompletionStatusSnapshot): void {
    notification.dispatchAttention(payload)
  }

  const completionIdentityFor = (state: string, agentType: string | undefined, timestamp: number) =>
    notification.completionIdentityFor(state, agentType, timestamp)
  const hookCompletionIdentity = (payload: AgentCompletionStatusSnapshot) =>
    notification.hookCompletionIdentity(payload)
  const hookCompletionAgentIdentity = (payload: AgentCompletionStatusSnapshot) =>
    notification.hookCompletionAgentIdentity(payload)
  const doneShouldUseQuietWindow = (payload: AgentCompletionStatusSnapshot) =>
    notification.doneShouldUseQuietWindow(payload)

  function scheduleHookDoneCompletion(title: string, payload: AgentCompletionStatusSnapshot): void {
    notification.scheduleHookDoneCompletion(title, payload)
  }

  notification = createAgentCompletionNotificationController({
    options,
    state: completionState,
    processState,
    identityScope
  })

  function recordWorkingBoundary(stateStartedAt: number | undefined): void {
    identityScope.recordWorkingBoundary(stateStartedAt)
  }

  function clearWorkingBoundary(): void {
    identityScope.clearWorkingBoundary()
  }

  function turnCompletedAtAlreadyHandled(turnCompletedAt: number): boolean {
    return identityScope.turnCompletedAtAlreadyHandled(turnCompletedAt)
  }

  function rememberHandledTurnCompletedAt(turnCompletedAt: number): void {
    identityScope.rememberTurnCompletedAt(turnCompletedAt)
  }

  function consumePendingStampedTailForAgent(
    agentIdentity: string | null,
    completionIdentity: string | null
  ): boolean {
    return identityScope.consumePendingStampedTailForAgent(agentIdentity, completionIdentity)
  }

  function consumeStampedTailForCurrentCoordinator(turnCompletedAt: number): void {
    identityScope.consumeStampedTail(turnCompletedAt)
  }

  function hasUnconsumedStampedTail(): boolean {
    return identityScope.hasUnconsumedStampedTail()
  }

  pendingTitle = createPendingTitleController({
    hasAgentEvidence: () => hasAgentRunEvidence,
    onEligible: dispatchPendingTitleIfEligible,
    onExpired: () => {},
    requestInspection: () => processMonitor.requestInspection('pending-title'),
    schedulePoll: () => processMonitor.scheduleNextPoll()
  })
  processMonitor = createAgentCompletionProcessMonitor({
    options,
    state: processState,
    pendingTitle,
    establishAgentEvidence,
    clearAgentRunEvidence,
    hasPendingHookDone: () => completionState.pendingHookDoneTimer !== null,
    dispatchCompletion
  })

  titleObserver = createAgentCompletionTitleObserver({
    getLastStatus: () => lastTitleStatus,
    setLastStatus: (status) => {
      lastTitleStatus = status
    },
    hasAgentEvidence: () => agentIdentityEstablished && hasAgentRunEvidence,
    establishAgentEvidence,
    recordPaneActivity,
    recordTitleWorking,
    holdTitleCompletionPending,
    hasPendingTitle: () => pendingTitle.get() !== null,
    dropPendingTitle,
    claimTitleCompletion: (title) => titleClaim.claim(title),
    dispatchTitleCompletion: (title) =>
      dispatchCompletion('title', title, {
        completionIdentity: {
          source: 'title',
          identity: title,
          agentIdentity: titleObserver.titleCompletionAgentIdentity(title)
        }
      })
  })

  function dropPendingTitle(): void {
    pendingTitle.drop()
    titleClaim.cancelOwnedIdle()
  }

  function dispatchPendingTitleIfEligible(): void {
    const currentPendingTitle = pendingTitle.get()
    if (
      !currentPendingTitle ||
      !currentPendingTitle.validatedByFreshInspection ||
      !agentIdentityEstablished ||
      !hasAgentRunEvidence
    ) {
      return
    }
    const title = currentPendingTitle.title
    dropPendingTitle()
    titleObserver.dispatchTitle(title)
  }

  function holdTitleCompletionPending(title: string): void {
    pendingTitle.hold(title)
  }

  function recordPaneActivity(): void {
    processMonitor.recordActivity()
  }

  function observeOutputActivity(): void {
    recordPaneActivity()
  }

  function recordTitleWorking(title: string | null): boolean {
    // Why: hooks can report `done` before title tracking notices the next milestone, so the working title must cancel that provisional done.
    clearPendingHookDone()
    if (
      completionState.lastCompletionSource === 'hook' &&
      Date.now() - completionState.lastCompletionAt < COMPLETION_REPLAY_GUARD_MS
    ) {
      return false
    }
    completionState.workingStatusObserved = true
    completionState.requiresFreshWorking = false
    // Why: the turn is tracked even on a hook-owned pane, in case its end turns out ambiguous.
    if (!titleClaim.keepsHookReceipt(title) && !hasUnconsumedStampedTail()) {
      identityScope.deleteLast()
    }
    completionState.currentTurn += 1
    dropPendingTitle()
    return true
  }

  function observeTitleWorking(): void {
    recordTitleWorking(null)
  }

  hookObserver = createAgentCompletionHookObserver({
    options,
    state: completionState,
    establishAgentEvidence,
    recordPaneActivity,
    clearPendingHookDone,
    clearPendingAuthAttention: notification.clearPendingAuthAttention,
    dispatchAttention,
    dispatchCompletion: (source, title, override) =>
      dispatchCompletion(
        source,
        title,
        override as Parameters<typeof notification.dispatchCompletion>[2]
      ),
    scheduleHookDoneCompletion,
    doneShouldUseQuietWindow,
    hookCompletionIdentity,
    hookCompletionAgentIdentity,
    completionIdentityFor,
    openStampedTail: (timestamp) => identityScope.openStampedTail(timestamp),
    rememberHandledTurnCompletedAt,
    rememberDeferredTurnCompletedAt: (timestamp) =>
      identityScope.rememberDeferredTurnCompletedAt(timestamp),
    isDeferredTurnCompletedAt: (timestamp) => identityScope.isDeferredTurnCompletedAt(timestamp),
    turnCompletedAtAlreadyHandled,
    consumePendingStampedTailForAgent,
    consumeStampedTailForCurrentCoordinator,
    clearOriginStampedTail: () => identityScope.clearOriginStampedTail(),
    retirePreviousTurnCompletion: () => identityScope.retirePreviousTurnCompletion(),
    recordWorkingBoundary,
    dropPendingTitle
  })

  lifecycle = createAgentCompletionLifecycle({
    state: completionState,
    processState,
    identityScope,
    clearPendingHookDone,
    clearPendingAuthAttention: notification.clearPendingAuthAttention,
    dropPendingTitle,
    clearWorkingBoundary,
    incrementGeneration: () => processMonitor.incrementGeneration(),
    clearPollTimer: () => processMonitor.clearPollTimer(),
    isLive: options.isLive,
    clearEvidence: () => {
      agentIdentityEstablished = false
      hasAgentRunEvidence = false
    },
    clearTitleStatus: () => {
      lastTitleStatus = null
    }
  })

  return {
    observeTitle: titleObserver.observeTitle,
    observeClassifiedTitleCompletion: titleObserver.observeClassifiedTitleCompletion,
    observeTitleWorking,
    observeOutputActivity,
    observeHiddenOutputActivity: () => processMonitor.recordHiddenOutputActivity(),
    observeForegroundChange: recordPaneActivity,
    observeInputActivity: () => processMonitor.recordInputActivity(),
    observeHookStatus: hookObserver.observeHookStatus,
    seedHookStatus: hookObserver.seedHookStatus,
    startProcessTracking: () => processMonitor.start(),
    observeForegroundAgentProcess: processMonitor.observeRecognizedProcess,
    hasPendingHookDoneCompletion: lifecycle.hasPendingHookDoneCompletion,
    canAnnounceCompletion: notification.canAnnounceCompletion,
    establishHostAttestedAgentEvidence: establishAgentEvidence,
    resetCompletionState: lifecycle.resetCompletionState,
    dispose: lifecycle.dispose
  }
}
