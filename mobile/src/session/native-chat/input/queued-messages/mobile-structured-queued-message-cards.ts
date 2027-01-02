import { stripSentImagePromptMarkers } from '../../../../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import type { AgentSessionFailureFact } from '../../../../../../src/shared/agent-session/failures/agent-session-failure'
import { mobileTuiAgentLabel } from '../../../../agents/mobile-tui-agents'
import { mobileAgentSessionWriteNoticeText } from '../../agent-session/agent-session-write-notice-copy'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { nativeChatNoticeCopy } from '../../transcript/notices/native-chat-notice-copy'
import { ORCA_SENDER } from '../../../../../../src/shared/native-chat/input/queued-messages/queued-message-edit'
import { tookOverLabel } from '../../../../../../src/shared/native-chat/took-over-notice'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { agentSessionVisibleFailureFacts } from '../../../../../../src/shared/agent-session/failures/agent-session-visible-failures'
import { structuralValuesEqual } from '../../../../../../src/shared/collections/structural-value-equality'
import {
  QUEUED_MESSAGE_PAUSED_SEND_FAILED,
  type AgentSessionQueuedMessage
} from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import {
  projectQueuedMessageCards,
  queuedMessageCardLine,
  queuedMessageCardNeedsAttention,
  queuedMessageReturnedNotice,
  type QueuedMessageCard
} from '../../../../../../src/shared/agent-session/view/structured-agent-session-queued-cards'
// The shared projection decides each card's hold; this layer words it for the phone.

export type MobileQueuedMessageCard = QueuedMessageCard & {
  /** The text, or for a card of images alone, the image's name or their count. */
  line: string
  /** Orca or an automation, above the line; empty when the line itself says it. */
  sender?: string
  needsAttention: boolean
  /** The host marks the queue as held by a usage limit, in place of a pause. */
  limitHeld?: true
  // Leave plain waits uncaptioned; the question or queue-pause row already explains the hold.
  caption: string | null
  /** Set on the switch that only this chat's background commands hold. */
  stopCommands?: { consent: object; request: () => Promise<boolean> }
}

function queuedMessageCardCaption(
  card: QueuedMessageCard,
  agentName: string | undefined,
  statedFailures: readonly AgentSessionFailureFact[],
  t: Translate,
  hostUpdate: string | undefined,
  agentWorking: boolean,
  agentLabel: (agent: string) => string = mobileTuiAgentLabel
): string | null {
  switch (card.hold) {
    case 'returned': {
      const notice = queuedMessageReturnedNotice(
        card,
        card.returnedRejection?.kind === 'attachmentInvalid' && card.switchesTo
          ? agentLabel(card.switchesTo)
          : agentName,
        statedFailures
      )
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
    case 'sending':
      return null
    case 'turn':
    case 'queue-paused':
      if (!card.switchesTo) {
        return null
      }
      const destination = t('session.queuedMessageCardRow.switchesTo', 'Switches to {{agent}}', {
        agent: agentLabel(card.switchesTo)
      })
      return card.waitsForBackgroundTasks
        ? `${destination} · ${t('session.writeNotice.backgroundTasksRunning', 'Background tasks are still running.')}`
        : destination
  }
}

function queuedMessageCardWords(card: QueuedMessageCard, t: Translate) {
  const line =
    card.orca === 'bot-created'
      ? nativeChatNoticeCopy(t).botCreated
      : card.orca === 'took-over' && card.text
        ? tookOverLabel(card.text)
        : queuedMessageCardLine({
            ...card,
            displayText: stripSentImagePromptMarkers(
              card.displayText ?? card.text,
              card.images?.length ?? 0
            )
          })
  const sender = card.automationRun
    ? t('session.queuedMessageCardRow.automation', 'Automation')
    : card.orca
      ? ORCA_SENDER
      : ''
  return { line: line || sender, sender: line && sender }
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
    agentLabel?: (agent: string) => string
  } = {}
): MobileQueuedMessageCard[] {
  return projectQueuedMessageCards(queuedMessages, submissions, facts).map((card) => ({
    ...card,
    ...queuedMessageCardWords(card, t),
    needsAttention: queuedMessageCardNeedsAttention(card),
    caption: queuedMessageCardCaption(
      card,
      facts.agentName,
      facts.statedFailures ?? [],
      t,
      facts.hostUpdate,
      facts.agentWorking === true,
      facts.agentLabel
    )
  }))
}

export type MobileQueueingSend = Pick<AgentSessionQueuedMessage, 'body' | 'targetAgent'> & {
  clientMessageId: string
}

/** This phone's sends on their way to the queue, read as the cards the host will list last. */
export function mobileSendingQueuedMessageCards(
  sends: readonly MobileQueueingSend[],
  queuedMessages: readonly AgentSessionQueuedMessage[] | null | undefined,
  submissions: readonly AgentJournalSubmission[],
  t: Translate,
  facts: Parameters<typeof mobileQueuedMessageCards>[3]
): MobileQueuedMessageCard[] {
  const sending = sends.map(
    ({ clientMessageId, body, targetAgent }, index): AgentSessionQueuedMessage => ({
      messageId: clientMessageId,
      position: Number.MAX_SAFE_INTEGER - sends.length + index,
      body,
      state: 'waiting',
      ...(targetAgent ? { targetAgent } : {})
    })
  )
  const sendingIds = new Set(sending.map((message) => message.messageId))
  return mobileQueuedMessageCards([...(queuedMessages ?? []), ...sending], submissions, t, facts)
    .filter((card) => sendingIds.has(card.messageId))
    .map((card) => ({ ...card, hold: 'sending', resumeEligible: undefined }))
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
