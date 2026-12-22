import { stripSentImagePromptMarkers } from '../../../../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import type { AgentSessionFailureFact } from '../../../../../../src/shared/agent-session/failures/agent-session-failure'
import { mobileTuiAgentLabel } from '../../../../agents/mobile-tui-agents'
import { mobileAgentSessionWriteNoticeText } from '../../agent-session/agent-session-write-notice-copy'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { agentSessionVisibleFailureFacts } from '../../../../../../src/shared/agent-session/failures/agent-session-visible-failures'
import { structuralValuesEqual } from '../../../../../../src/shared/collections/structural-value-equality'
import {
  QUEUED_MESSAGE_PAUSED_SEND_FAILED,
  WRITER_RETRY_REVISION_PATTERN,
  type AgentSessionQueuedMessage
} from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import {
  projectQueuedMessageCards,
  queuedMessageCardOffersSend,
  queuedMessageCardLine,
  queuedMessageCardNeedsAttention,
  queuedMessageReturnedNotice,
  type QueuedMessageCard
} from '../../../../../../src/shared/agent-session/view/structured-agent-session-queued-cards'
// The shared projection decides each card's hold; this layer words it for the phone.

export type MobileQueuedMessageCard = QueuedMessageCard & {
  /** The text, or for a card of images alone, the image's name or their count. */
  line: string
  needsAttention: boolean
  // Leave plain waits uncaptioned; the question or queue-pause row already explains the hold.
  caption: string | null
}

export function mobileWriterRetryBlock(
  card: QueuedMessageCard
): AgentSessionQueuedMessage['writerRetryBlocked'] | 'invalid' {
  const { retryRevision, writerRetryBlocked } = card
  if (writerRetryBlocked === undefined && retryRevision === undefined) {
    return
  }
  if (card.state !== 'returned') {
    return 'invalid'
  }
  if (writerRetryBlocked !== undefined) {
    return (writerRetryBlocked === 'missingDestination' ||
      writerRetryBlocked === 'destinationUnavailable') &&
      retryRevision === undefined
      ? writerRetryBlocked
      : 'invalid'
  }
  if (typeof retryRevision !== 'string' || !WRITER_RETRY_REVISION_PATTERN.test(retryRevision)) {
    return 'invalid'
  }
}

export function mobileCardOffersSend(card: QueuedMessageCard, agentWorking: boolean): boolean {
  return !mobileWriterRetryBlock(card) && queuedMessageCardOffersSend(card, agentWorking)
}

function queuedMessageCardCaption(
  card: QueuedMessageCard,
  agentName: string | undefined,
  statedFailures: readonly AgentSessionFailureFact[],
  t: Translate,
  hostUpdate: string | undefined,
  agentWorking: boolean
): string | null {
  const block = mobileWriterRetryBlock(card)
  if (block === 'destinationUnavailable') {
    return t(
      'chat.queuedMessages.writerDestinationUnavailable',
      "Orca can't verify the original Bot. Return to that Bot and review this message before retrying."
    )
  }
  if (block === 'missingDestination') {
    return t(
      'chat.queuedMessages.writerMissingDestination',
      "Orca can't verify the original destination. Check the original Codex conversation before recreating this message."
    )
  }
  if (block) {
    return t(
      'chat.queuedMessages.retryUnavailable',
      'Refresh the conversation and review this message before retrying.'
    )
  }
  switch (card.hold) {
    case 'returned': {
      const notice = queuedMessageReturnedNotice(card, agentName, statedFailures)
      if (notice === null) {
        return null
      }
      return notice === 'withdrawn'
        ? t('chat.queuedMessages.stoppedBeforeSent', 'Stopped before it was sent')
        : mobileAgentSessionWriteNoticeText(notice, t, hostUpdate)
    }
    case 'paused':
      // Absent or unknown (newer host) marker: a plain pause, promising no release rule.
      if (card.pausedReason !== QUEUED_MESSAGE_PAUSED_SEND_FAILED) {
        return t('chat.queuedMessages.pausedState', 'Paused')
      }
      // A run's send shows only while the agent is idle, so its caption names no button.
      if (card.automationRun) {
        return agentWorking
          ? t(
              'chat.queuedMessages.couldNotSendRetryAfterTurn',
              "Couldn't send · retry after this turn"
            )
          : t('chat.queuedMessages.couldNotSend', "Couldn't send")
      }
      return card.waitsForAgent
        ? t(
            'chat.queuedMessages.sendFailedWaitForAgent',
            "Couldn't send — tap Send to retry once the agent finishes"
          )
        : t('chat.offlineQueue.failed', "Couldn't send — tap Send to retry")
    // The phone draws no card for a send still on its way.
    case 'sending':
      return null
    case 'turn':
    case 'queue-paused':
      if (!card.switchesTo) {
        return null
      }
      const destination = t('session.queuedMessageCardRow.switchesTo', 'Switches to {{agent}}', {
        agent: mobileTuiAgentLabel(card.switchesTo)
      })
      return card.waitsForBackgroundTasks
        ? `${destination} · ${t('session.writeNotice.backgroundTasksRunning', 'Background tasks are still running.')}`
        : destination
  }
}

export function mobileQueuedMessageCards(
  queuedMessages: readonly AgentSessionQueuedMessage[] | null | undefined,
  submissions: readonly AgentJournalSubmission[],
  t: Translate,
  facts: {
    agentWorking?: boolean
    chatAgent?: string
    nextWhileMonitoring?: string | null
    queuePaused?: boolean
    agentName?: string
    statedFailures?: readonly AgentSessionFailureFact[]
    /** The chat's computer's shared update line, so a returned card's update notice names it. */
    hostUpdate?: string
  } = {}
): MobileQueuedMessageCard[] {
  return projectQueuedMessageCards(queuedMessages, submissions, facts).map((card) => ({
    ...card,
    line: queuedMessageCardLine({
      ...card,
      displayText: stripSentImagePromptMarkers(
        card.displayText ?? card.text,
        card.images?.length ?? 0
      )
    }),
    needsAttention: queuedMessageCardNeedsAttention(card),
    caption: queuedMessageCardCaption(
      card,
      facts.agentName,
      facts.statedFailures ?? [],
      t,
      facts.hostUpdate,
      facts.agentWorking === true
    )
  }))
}

const NO_FACTS: readonly AgentSessionFailureFact[] = []

/** A returned card's caption reads the transcript: streamed text keeps the same facts, so the cards stay. */
export function createStatedFailureFacts() {
  let last = NO_FACTS
  return (items: readonly AgentJournalRenderItem[] | undefined) => {
    const next = items ? agentSessionVisibleFailureFacts(items) : NO_FACTS
    last = structuralValuesEqual(next, last) ? last : next
    return last
  }
}
