import { useMemo, useState } from 'react'
import type { AgentSessionUnavailable } from '../../../../../shared/agent-session/failures/agent-session-availability'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  advanceSignInRefusalTracker,
  isSignInLaunchFailure,
  isSignInReturnedCard,
  resolveLatestUnresolvedSignInFailureRow,
  type SignInRefusalTrackerInput,
  type SignInRefusalTrackerState
} from '../../../../../shared/native-chat/sign-in/native-chat-sign-in-state'
import type { useStructuredNativeChatSubmitReveal } from '../pane/actions/use-structured-native-chat-submit-reveal'
import type { useNativeChatProvisionalLaunch } from './use-native-chat-provisional-launch'

export type NativeChatSignInRefusalState = {
  /** Changes ONLY on a proven new sign-in refusal or chat scope change so neutral unconfirmed state resets cleanly. */
  refusalResetKey: string
  /** Advances ONLY when a genuinely new sign-in refusal occurs after initial mount (live-region trigger). */
  refusalAnnouncementId: number
  /** Active sign-in diagnostic text (unsanitized; sanitized once inside `NativeChatSignInCard`). */
  diagnostic: string | undefined
  /** True ONLY when an unresolved sign-in-classified refusal exists (never usage-limit/network/cancel/otherFolder). */
  hasActiveSignInRefusal: boolean
}

/**
 * Derives a monotonic refusal-reset key and announcement sequence solely from sign-in-classified
 * journal, queue, launch, and availability sources.
 */
export function useNativeChatSignInRefusalState(input: {
  scopeKey: string
  structureRows: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
  provisionalLaunch: ReturnType<typeof useNativeChatProvisionalLaunch>
  submits: ReturnType<typeof useStructuredNativeChatSubmitReveal>
  unavailable: AgentSessionUnavailable | null | undefined
  hasWslHostOffer: boolean
  hasLoginCommand: boolean
}): NativeChatSignInRefusalState {
  const {
    scopeKey,
    structureRows,
    submissions,
    provisionalLaunch,
    submits,
    unavailable,
    hasWslHostOffer,
    hasLoginCommand
  } = input

  const unresolvedRow = useMemo(
    () => resolveLatestUnresolvedSignInFailureRow(structureRows, submissions, hasLoginCommand),
    [structureRows, submissions, hasLoginCommand]
  )

  const headCard = submits.queuedMessages.cards[0]
  const headPending = headCard ? submits.queuedMessages.pending(headCard.messageId) : null
  const activeCardIds = useMemo(
    () => submits.queuedMessages.cards.map((card) => card.messageId),
    [submits.queuedMessages.cards]
  )
  const launchIsOtherFolder =
    provisionalLaunch.failure?.code === 'agent_session_identity_required' &&
    provisionalLaunch.failure.details?.otherFolder === true

  const snapshot: SignInRefusalTrackerInput = {
    scopeKey,
    launchLifecycle: provisionalLaunch.lifecycle,
    launchFailure: provisionalLaunch.failure,
    launchFailureReason: provisionalLaunch.failure?.details?.reason,
    launchIsOtherFolder,
    launchHasWslHostOffer: hasWslHostOffer,
    launchStarting: provisionalLaunch.starting,
    headCard,
    headPending,
    activeCardIds,
    submissions,
    unresolvedRow,
    availNotSignedIn: unavailable?.reason === 'notSignedIn',
    hasLoginCommand
  }

  const [tracker, setTracker] = useState<SignInRefusalTrackerState>(() =>
    advanceSignInRefusalTracker(null, snapshot)
  )
  const nextTracker = advanceSignInRefusalTracker(tracker, snapshot)
  if (nextTracker !== tracker) {
    setTracker(nextTracker)
  }

  const launchIsSignIn = isSignInLaunchFailure({
    lifecycle: provisionalLaunch.lifecycle,
    failureReason: provisionalLaunch.failure?.details?.reason,
    isOtherFolder: launchIsOtherFolder,
    hasWslHostOffer,
    hasLoginCommand
  })
  const headCardIsSignIn = isSignInReturnedCard(headCard, hasLoginCommand)

  const diagnostic =
    (launchIsSignIn ? provisionalLaunch.failure?.causeText : undefined) ??
    unresolvedRow?.fact?.detail?.text ??
    (headCardIsSignIn ? (headCard?.returnedReason ?? undefined) : undefined)

  return {
    refusalResetKey: `${nextTracker.scopeKey}|${nextTracker.refusalSeq}`,
    refusalAnnouncementId: nextTracker.announcementId,
    diagnostic,
    hasActiveSignInRefusal: nextTracker.hasActiveSignInRefusal
  }
}
