// One background update as a fold row says it: who sent it and its first line ("Quill: Copy pass
// done"). Read from the row alone, so a fold row never mounts its members to word them.
import type { Translate } from '@/i18n/use-translate'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { agentMessagePrimarySender } from '../../../../../../shared/agent-session/view/messages/agent-message-presentation'
import { agentMessageTranscriptText } from '../../../../../../shared/agent-session/view/messages/agent-message-display-text'
import { agentMessagePreviewLine } from '../../../../../../shared/agent-session/view/messages/agent-message-preview-line'
import { isBotItemMailSource } from '../../../../../../shared/bots/bot-item-owner'
import {
  BOT_REQUEST_CARD_COPY,
  sentRequestHeading
} from '../../../../../../shared/bots/bot-request-card-view'
import {
  nativeChatBotCardOf,
  nativeChatBotMessageCardOf,
  type NativeChatBotCardKind
} from '../../../../../../shared/native-chat/bot-cards/native-chat-bot-card-kind'
import { nativeChatNoticeBlock } from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'

export type NativeChatBotUpdateMark =
  | 'agent'
  | 'item'
  | 'automation'
  | 'tool'
  | 'memory'
  | 'request'

export type NativeChatBotUpdateLine = {
  /** Who it is from: an agent's name or an automation's; null when nothing names one. */
  sender: string | null
  line: string
  /** Which bare icon draws for this update in the collapsed fold stack. */
  mark: NativeChatBotUpdateMark
}

function firstLine(text: string): string {
  return agentMessagePreviewLine(text).line
}

function sentRequestLine(
  purpose: 'question' | 'handoff',
  recipient: string,
  subject: string,
  t: Translate,
  computer?: string
): string {
  const heading =
    sentRequestHeading(purpose) === 'asked'
      ? t('components.native-chat.botRequest.asked', BOT_REQUEST_CARD_COPY.asked)
      : t('components.native-chat.botRequest.handedTo', BOT_REQUEST_CARD_COPY.handedTo)
  return firstLine([`${heading} ${recipient}`, computer, subject].filter(Boolean).join(' · '))
}

function cardMark(kind: NativeChatBotCardKind): NativeChatBotUpdateMark {
  switch (kind) {
    case 'toolAdded':
      return 'tool'
    case 'memoryUpdated':
      return 'memory'
    case 'botRequest':
    case 'sentSessionRequest':
    case 'workerMailReceipt':
      return 'request'
    case 'composioSetup':
    case 'connectorOffer':
    case 'createOffer':
    case 'googleSetup':
    case 'importDone':
    case 'importPlan':
    case 'webhook':
      return 'item'
  }
}

function cardLine(kind: string, t: Translate): string {
  switch (kind) {
    case 'memoryUpdated':
      return t('components.native-chat.botFold.memoryUpdated', 'Memory updated')
    case 'toolAdded':
      return t('components.native-chat.botFold.toolAdded', 'Tool added')
    case 'importDone':
      return t('components.native-chat.botFold.importDone', 'Import finished')
    default:
      return ''
  }
}

const lines = new WeakMap<NativeChatMessage, Map<Translate, NativeChatBotUpdateLine>>()

function deriveLine(message: NativeChatMessage, t: Translate): NativeChatBotUpdateLine {
  if (message.from) {
    const text = agentMessageTranscriptText(message.blocks, message.from, message.shortened)
    return {
      sender: agentMessagePrimarySender(message.from)?.name ?? null,
      line: firstLine(text),
      mark: isBotItemMailSource(message.from) ? 'item' : 'agent'
    }
  }
  const run = message.automationRun
  if (run) {
    return {
      sender: run.automation.name,
      line: t('components.native-chat.botFold.ran', 'Ran'),
      mark: 'automation'
    }
  }
  if (message.automationSaved) {
    return {
      sender: message.automationSaved.automation.name,
      line:
        message.automationSaved.change === 'created'
          ? t('components.native-chat.botFold.automationCreated', 'Automation created')
          : t('components.native-chat.botFold.automationUpdated', 'Automation updated'),
      mark: 'automation'
    }
  }
  if (message.waitEnded) {
    return {
      sender: message.waitEnded.automation.name,
      line: t('components.native-chat.botFold.waitOver', 'Wait over'),
      mark: 'automation'
    }
  }
  const card = nativeChatBotMessageCardOf(message)
  if (card) {
    return { sender: null, line: cardLine(card.kind, t), mark: cardMark(card.kind) }
  }
  const notice = nativeChatNoticeBlock(message.blocks)
  if (notice?.automationResult) {
    return {
      sender: notice.automationResult.automationName,
      line: firstLine(notice.automationResult.result),
      mark: 'automation'
    }
  }
  const noticeCard = notice ? nativeChatBotCardOf(notice) : null
  if (noticeCard) {
    if (noticeCard.kind === 'botRequest') {
      const card = noticeCard.value
      const computer = card.client
        ? card.client.computer.trim() ||
          t('components.native-chat.clientAsk.pairedComputer', 'Paired computer')
        : undefined
      return {
        sender: null,
        line: sentRequestLine(card.purpose, card.toBotName, card.subject, t, computer),
        mark: 'request'
      }
    }
    if (noticeCard.kind === 'sentSessionRequest') {
      const card = noticeCard.value
      return {
        sender: null,
        line: sentRequestLine(card.purpose, card.recipient, card.subject, t),
        mark: 'request'
      }
    }
    return { sender: null, line: cardLine(noticeCard.kind, t), mark: cardMark(noticeCard.kind) }
  }
  return {
    sender: null,
    line: firstLine(deriveNativeChatRowContent(message.blocks).markdown),
    mark: 'item'
  }
}

/** Kept per row and language, so a fold re-rendering for a new arrival words only the new row. */
export function nativeChatBotUpdateLine(
  message: NativeChatMessage,
  t: Translate
): NativeChatBotUpdateLine {
  let byLanguage = lines.get(message)
  if (!byLanguage) {
    byLanguage = new Map()
    lines.set(message, byLanguage)
  }
  let line = byLanguage.get(t)
  if (!line) {
    line = deriveLine(message, t)
    byLanguage.set(t, line)
  }
  return line
}
