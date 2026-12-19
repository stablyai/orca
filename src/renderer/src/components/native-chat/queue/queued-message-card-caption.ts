import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { agentSessionWriteNoticeText } from '@/components/native-chat/messages/notices/agent-session-write-notice-text'
import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { AgentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import type { Translate } from '@/i18n/use-translate'
import type { AgentJournalSubmission } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionProvenUnwritten } from '../../../../../shared/agent-session/requests/agent-session-queued-submission'
import {
  queuedMessageReturnedNotice,
  type QueuedMessageCard
} from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'

export type BotRetryContext = {
  agent: string
  submissions: readonly AgentJournalSubmission[]
}
export type BotRetryNotice = { caption: string; blocked: boolean }

// A teammate view can project a local bot, and a local folder can point into WSL.
export function isLocalBotRetry(
  target: RuntimeClientTarget,
  botHost: ExecutionHostId | undefined,
  folder: string | undefined
): boolean {
  return target.kind === 'local' && botHost === 'local' && !isWslUncPath(folder ?? '')
}

// A partial transcript can rule out Retry, but only the host can authorize one.
export function botWriterRetryNotices(
  bot: BotRetryContext | undefined,
  cards: readonly QueuedMessageCard[],
  working: boolean,
  t: Translate,
  agentName?: string,
  statedFailures?: readonly AgentSessionFailureFact[]
): Map<string, BotRetryNotice> | undefined {
  let notices: Map<string, BotRetryNotice> | undefined
  for (const card of cards) {
    // The host can still recognize a protected draft after its Bot leaves the catalog.
    if (card.writerRetryBlocked !== undefined) {
      notices ??= new Map()
      notices.set(card.messageId, {
        blocked: true,
        caption:
          card.writerRetryBlocked === 'missingDestination'
            ? missingWriterDestination(t)
            : t(
                'components.native-chat.queuedMessages.writerDestinationUnavailable',
                "Orca can't verify the original Bot. Return to that Bot and review this message before retrying."
              )
      })
      continue
    }
    // A guarded card keeps its revision when a later attempt fails for a different reason.
    const writerConflict = card.returnedRejection?.kind === 'conversationOpenElsewhere'
    if (
      !bot ||
      card.state !== 'returned' ||
      (!writerConflict && !card.retryRevision) ||
      card.automationRun ||
      card.command ||
      card.from
    ) {
      continue
    }
    notices ??= new Map()
    if (!card.retryRevision) {
      notices.set(card.messageId, { blocked: true, caption: missingWriterDestination(t) })
      continue
    }
    const uncertain = bot.submissions.some(
      (send) =>
        (send.keptAsQueuedMessageId === card.messageId ||
          send.queuedMessageId === card.messageId) &&
        (send.dispatchState !== 'rejected' ||
          send.answeredInTurn ||
          send.providerItemId !== null ||
          !agentJournalSubmissionProvenUnwritten(send))
    )
    const reason = uncertain
      ? t(
          'components.native-chat.queuedMessages.writerUncertain',
          'Delivery is unclear. Check the original Codex conversation before sending again.'
        )
      : bot.agent !== 'codex' || card.targetsOtherAgent
        ? t(
            'components.native-chat.queuedMessages.writerSwitch',
            'Switch back to Codex to retry this message.'
          )
        : working
          ? t(
              'components.native-chat.queuedMessages.writerWait',
              'Wait for the current turn to finish before retrying.'
            )
          : card !== cards[0]
            ? t(
                'components.native-chat.queuedMessages.writerEarlier',
                'Handle the earlier queued messages before retrying.'
              )
            : null
    const caption = writerConflict
      ? (reason ??
        t(
          'components.native-chat.queuedMessages.writerRetry',
          'Another Codex client may still be using this conversation. Retry once it releases the conversation.'
        ))
      : [queuedMessageCardCaption(card, agentName, statedFailures, t, working), reason]
          .filter(Boolean)
          .join(' ')
    notices.set(card.messageId, { blocked: reason !== null, caption })
  }
  return notices
}

function missingWriterDestination(t: Translate): string {
  return t(
    'components.native-chat.queuedMessages.writerMissingDestination',
    "Orca can't verify the original destination. Check the original Codex conversation before recreating this message."
  )
}

/** The visible caption under the text; the default waiting hold needs none. */
export function queuedMessageCardCaption(
  card: QueuedMessageCard,
  agentName?: string,
  statedFailures: readonly AgentSessionFailureFact[] = [],
  t: Translate = translate,
  agentWorking = false
): string | null {
  switch (card.hold) {
    case 'returned': {
      const notice = queuedMessageReturnedNotice(card, agentName, statedFailures)
      if (notice === null) {
        return null
      }
      return notice === 'withdrawn'
        ? t('components.native-chat.queuedMessages.withdrawnHold', 'Stopped before it was sent')
        : agentSessionWriteNoticeText(notice)
    }
    case 'paused':
      // Localize known pause markers; unknown newer-host markers fall back to a plain pause.
      if (card.pausedReason === QUEUED_MESSAGE_PAUSED_SEND_FAILED) {
        if (card.automationRun && agentWorking) {
          return t(
            'components.native-chat.queuedMessages.couldNotSendRetryAfterTurn',
            "Couldn't send · retry after this turn"
          )
        }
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
