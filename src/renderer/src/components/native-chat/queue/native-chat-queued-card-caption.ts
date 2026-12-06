// What a queued card's caption says, and the folded header's, from the card's hold.
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { agentSessionWriteNoticeText } from '@/components/native-chat/messages/notices/agent-session-write-notice-text'
import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  queuedMessageReturnedNotice,
  type QueuedMessageCard
} from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import {
  readAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import { selectionPauseWayOut } from '../../../../../shared/agent-session/failures/structured-agent-session-rejection-words'
import { readerUsageLimitResetWords } from '../messages/notices/agent-session-reader-reset-words'
import { queuedMessagePausedAction } from './native-chat-queued-paused-card'

/** The folded header's caption: the first attention card's, with a paused card's way out apart. */
export type QueuedMessageHeaderCaption = {
  text: string
  reason: string | null
  action: string | null
}

export function queuedMessageHeaderCaption(
  card: QueuedMessageCard,
  agentName: string | undefined,
  statedFailures: readonly AgentSessionFailureFact[] = [],
  t: Translate = translate
): QueuedMessageHeaderCaption | null {
  const text = queuedMessageCardCaption(card, agentName, statedFailures, t)
  return text === null
    ? null
    : {
        text,
        reason: queuedMessageCardCaption(card, agentName, statedFailures, t, 'reason'),
        action: queuedMessagePausedAction(card)
      }
}

/** The visible caption under the text; the default waiting hold needs none. `reason` leaves out a
 *  paused card's way out, which its caption sets apart. */
export function queuedMessageCardCaption(
  card: QueuedMessageCard,
  agentName?: string,
  statedFailures: readonly AgentSessionFailureFact[] = [],
  t: Translate = translate,
  form: 'caption' | 'reason' = 'caption'
): string | null {
  switch (card.hold) {
    case 'returned': {
      const notice = queuedMessageReturnedNotice(
        card,
        agentName,
        statedFailures,
        readerUsageLimitResetWords
      )
      if (notice === null) {
        return null
      }
      if (notice === 'withdrawn') {
        return t(
          'components.native-chat.queuedMessages.withdrawnHold',
          'Stopped before it was sent'
        )
      }
      const wayOut =
        form === 'reason'
          ? selectionPauseWayOut(readAgentSessionFailureFact(card.returnedRejection))
          : null
      return agentSessionWriteNoticeText(notice.filter((part) => part !== wayOut))
    }
    case 'paused':
      // Localize known pause markers; unknown newer-host markers fall back to a plain pause.
      if (card.pausedReason === QUEUED_MESSAGE_PAUSED_SEND_FAILED) {
        // Its Send shows only while the agent is idle; the words match what is on the card.
        return card.waitsForAgent
          ? t(
              'components.native-chat.queuedMessages.pausedSendFailedWaiting',
              "Couldn't send — press Send to retry once the agent finishes."
            )
          : t('components.native-chat.queuedMessages.couldNotSend', "Couldn't send")
      }
      return t('components.native-chat.queuedMessages.paused', 'Paused')
    case 'sending':
    case 'turn':
    case 'queue-paused':
      // Plainly queued; a paused queue's header row carries the why.
      return null
  }
}
