import { useLayoutEffect, useMemo } from 'react'
import type { AgentJournalSubmission } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import { agentJournalSubmissionReturnedToCard } from '../../../../../../src/shared/agent-session/requests/agent-session-queued-submission'
import { dispatchWasWithdrawn } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { structuredAgentSessionSettledSends } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-settlement'
import { returnMobileNativeChatInFlightSend } from '../drafts/mobile-native-chat-draft-store'
import {
  claimMobileNativeChatInFlightSends,
  mobileNativeChatInFlightSendIds,
  readMobileNativeChatInFlightSend,
  recordMobileNativeChatPriorReplyAcceptance,
  settleMobileNativeChatInFlightSend
} from './mobile-native-chat-in-flight-sends'
import { mobileStructuredReplyTakenOver } from './mobile-native-chat-offline-replies'
import type { MobileStructuredSendReceipt } from './mobile-structured-send-recorded-read'
import { unconfirmedReplyQueuedMessage } from './use-mobile-native-chat-unconfirmed-sends'
import {
  settleRecordedMobileNativeChatReplies,
  useMobileNativeChatOfflineSends
} from './mobile-native-chat-offline-sends'

type Disposition = MobileStructuredSendReceipt['disposition']

export function useMobileStructuredRecoveryProjection({
  composerScopeKey = null,
  sessionId = null,
  submissions,
  queuedMessages
}: {
  composerScopeKey?: string | null
  sessionId?: string | null
  submissions: readonly AgentJournalSubmission[]
  queuedMessages: readonly AgentSessionQueuedMessage[] | null
}) {
  const projection = useMemo(
    () =>
      mobileStructuredRecoveryProjection(
        submissions,
        queuedMessages ?? [],
        composerScopeKey,
        sessionId
      ),
    [composerScopeKey, queuedMessages, sessionId, submissions]
  )
  const offlineSends = useMobileNativeChatOfflineSends(composerScopeKey)
  useLayoutEffect(() => {
    if (composerScopeKey && sessionId && offlineSends.length) {
      recordMobileNativeChatPriorReplyAcceptance(
        composerScopeKey,
        sessionId,
        projection.replyAccepted
      )
      settleRecordedMobileNativeChatReplies(
        composerScopeKey,
        sessionId,
        projection.replyDisposition
      )
    }
  }, [composerScopeKey, sessionId, offlineSends, projection])
  return projection
}

export function claimMobileStructuredChatInFlightSends(scope: string | null, sessionId: string) {
  return claimMobileNativeChatInFlightSends(
    (savedScope, saved) =>
      saved.kind === 'structured' &&
      saved.sessionId === sessionId &&
      (!saved.reply || savedScope === scope)
  )
}

export function mobileStructuredSavedReplyId(clientMessageId: string): string | undefined {
  return mobileNativeChatInFlightSendIds(new Set([clientMessageId])).find(
    (id) => readMobileNativeChatInFlightSend(id)?.send.reply
  )
}

/** Journal rows record a Stop as rejected. Resume must not treat that as a failed reply. */
export function mobileStructuredJournalReplyDisposition(
  submission: Parameters<typeof dispatchWasWithdrawn>[0],
  queued: boolean
): Disposition | undefined {
  if (queued) {
    return 'waiting'
  }
  if (dispatchWasWithdrawn(submission)) {
    return 'withdrawn'
  }
  if (!submission) {
    return undefined
  }
  return submission.dispatchState === 'pending' ? 'waiting' : submission.dispatchState
}

function mobileStructuredRecoveryProjection(
  submissions: readonly AgentJournalSubmission[],
  queuedMessages: readonly AgentSessionQueuedMessage[],
  scope: string | null,
  sessionId: string | null
) {
  const queueIds = new Set(queuedMessages.map((message) => message.messageId))
  const { cards, recorded } = structuredAgentSessionSettledSends(submissions, [...queueIds])
  // A failed handoff belongs to its own attempt. Its card may already have been deleted.
  const handoffs = new Map<string, 'accepted' | 'waiting'>()
  for (const { queuedMessageId, dispatchState } of recorded.values()) {
    if (queuedMessageId === undefined) {
      continue
    }
    if (dispatchState === 'accepted') {
      handoffs.set(queuedMessageId, 'accepted')
    } else if (dispatchState === 'pending' && !handoffs.has(queuedMessageId)) {
      handoffs.set(queuedMessageId, 'waiting')
    }
  }
  const replyDisposition = (id: string): Disposition => {
    const submission = recorded.get(id)
    if (!submission || agentJournalSubmissionReturnedToCard(submission)) {
      const cardId = submission?.keptAsQueuedMessageId ?? id
      return queueIds.has(cardId) ? 'waiting' : handoffs.get(cardId)
    }
    return mobileStructuredJournalReplyDisposition(submission, queueIds.has(id))
  }
  return {
    replyDisposition,
    replyAccepted: (id: string) => mobileStructuredReplyTakenOver(replyDisposition(id)),
    hasSettled: (id: string) => {
      const replyId = mobileStructuredSavedReplyId(id)
      const entry = replyId ? readMobileNativeChatInFlightSend(replyId) : null
      return entry
        ? entry.scope === scope &&
            entry.send.sessionId === sessionId &&
            mobileStructuredReplyTakenOver(replyDisposition(id))
        : cards.has(id) || recorded.has(id)
    }
  }
}

export function settleMobileStructuredReply(
  id: string,
  clientMessageId: string,
  disposition: Disposition,
  onSendError: (message: string) => void
): void {
  const saved = readMobileNativeChatInFlightSend(id)?.send
  if (!saved || (saved.clientMessageId ?? saved.id) !== clientMessageId) {
    return
  }
  if (disposition === 'withdrawn') {
    settleMobileNativeChatInFlightSend(id, 'observed')
    return
  }
  if (mobileStructuredReplyTakenOver(disposition)) {
    settleMobileNativeChatInFlightSend(id, 'sent')
    return
  }
  const paused = disposition === 'absent' || disposition === 'rejected' ? 'failed' : 'unconfirmed'
  returnMobileNativeChatInFlightSend(id, paused)
  if (!saved.priorAttemptAccepted && (paused === 'unconfirmed' || saved.previouslyUnconfirmed)) {
    onSendError(unconfirmedReplyQueuedMessage())
  }
}

export function mobileStructuredReplyOutcome(
  receipt: MobileStructuredSendReceipt | null,
  loaded: Disposition
): Disposition {
  if (loaded === 'withdrawn' || receipt?.cancelled) {
    return 'withdrawn'
  }
  // Without a cancellation flag, a recorded rejection may be Stop. Only the journal can tell.
  if (receipt?.recorded && receipt.disposition === 'rejected' && receipt.cancelled === undefined) {
    return loaded
  }
  // A legacy boolean alone can describe even a withdrawn card with no journal row.
  return receipt?.disposition ?? loaded
}
