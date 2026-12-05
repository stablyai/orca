// One background update as a fold row says it: who sent it and its first line ("Quill: Copy pass
// done"). Read from the row alone, so a fold row never mounts its members to word them.
import type { Translate } from '@/i18n/use-translate'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { agentMessagePrimarySender } from '../../../../../../shared/agent-session/view/messages/agent-message-presentation'
import { agentMessageTranscriptText } from '../../../../../../shared/agent-session/view/messages/agent-message-display-text'
import { agentMessagePreviewLine } from '../../../../../../shared/agent-session/view/messages/agent-message-preview-line'
import { botItemNoteLines } from '../../../../../../shared/bots/bot-item-note-lines'
import { botRequestCardText } from '../../../../../../shared/bots/bot-request-card'
import {
  nativeChatBotCardOf,
  nativeChatBotMessageCardOf
} from '../../../../../../shared/native-chat/bot-cards/native-chat-bot-card-kind'
import {
  nativeChatBotNoteAskedItems,
  nativeChatBotNoteIsAnswer
} from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { nativeChatNoticeBlock } from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'

export type NativeChatBotUpdateLine = {
  /** Who it is from: an agent's name or an automation's; null when nothing names one. */
  sender: string | null
  line: string
  /** What draws its mark: the sending agent's avatar, or an automation's or Orca's own. */
  mark: 'agent' | 'automation' | 'orca'
}

function firstLine(text: string): string {
  return agentMessagePreviewLine(text).line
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
  if (message.botItemNote) {
    const note = message.botItemNote
    const asked = nativeChatBotNoteAskedItems(note)
    if (asked.length > 0) {
      const last = asked.at(-1)!
      const title = note.entries.findLast((entry) => entry.uid === last.uid)?.title
      const question = firstLine(last.question)
      return {
        sender: null,
        line:
          title && question && question !== title
            ? `${title}: ${question}`
            : question || title || '',
        mark: 'orca'
      }
    }
    if (nativeChatBotNoteIsAnswer(note)) {
      const comment = note.entries.findLast((entry) => entry.event === 'commented')
      const title = comment?.title ?? note.entries.at(-1)?.title ?? ''
      const answer = comment?.event === 'commented' ? firstLine(comment.text) : ''
      return {
        sender: null,
        line: answer
          ? t('components.native-chat.botFold.answeredItem', 'Answered {{title}}: {{answer}}', {
              title,
              answer
            })
          : t('components.native-chat.botFold.answeredItemTitle', 'Answered {{title}}', { title }),
        mark: 'orca'
      }
    }
    const noteLine = botItemNoteLines(note, t)[0]
    if (noteLine?.kind === 'comment') {
      return {
        sender: null,
        line: `${noteLine.item.title}: ${firstLine(noteLine.text)}`,
        mark: 'orca'
      }
    }
    if (noteLine?.kind === 'line') {
      const base = [
        noteLine.lead,
        noteLine.chat && [noteLine.chat.name, noteLine.chat.after].filter(Boolean).join(' '),
        noteLine.link && [noteLine.link.name, noteLine.link.after].filter(Boolean).join(' '),
        noteLine.items.map((item) => item.title).join(', '),
        noteLine.tail
      ]
        .filter(Boolean)
        .join(' ')
        .concat(noteLine.detail ? `: ${noteLine.detail}` : '')
      return { sender: null, line: firstLine(base), mark: 'orca' }
    }
  }
  if (message.from) {
    const text = agentMessageTranscriptText(message.blocks, message.from, message.shortened)
    return {
      sender: agentMessagePrimarySender(message.from)?.name ?? null,
      line: firstLine(text),
      mark: 'agent'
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
    return { sender: null, line: cardLine(card.kind, t), mark: 'orca' }
  }
  const notice = nativeChatNoticeBlock(message.blocks)
  if (notice?.automationResult) {
    return {
      sender: notice.automationResult.automationName,
      line: firstLine(notice.automationResult.result),
      mark: 'automation'
    }
  }
  const cardBlock =
    notice ??
    message.blocks.find((block) => block.type === 'text' && nativeChatBotCardOf(block) !== null)
  const noticeCard = cardBlock && cardBlock.type === 'text' ? nativeChatBotCardOf(cardBlock) : null
  if (noticeCard) {
    if (noticeCard.kind === 'botRequest') {
      return { sender: null, line: firstLine(botRequestCardText(noticeCard.value)), mark: 'orca' }
    }
    if (noticeCard.kind === 'sentSessionRequest') {
      const text = cardBlock && cardBlock.type === 'text' ? cardBlock.text : ''
      return { sender: null, line: firstLine(text), mark: 'orca' }
    }
    return { sender: null, line: cardLine(noticeCard.kind, t), mark: 'orca' }
  }
  return {
    sender: null,
    line: firstLine(deriveNativeChatRowContent(message.blocks).markdown),
    mark: 'orca'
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
