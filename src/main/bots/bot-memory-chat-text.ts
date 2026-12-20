import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { connectorMessageShownText } from '../../shared/connector-asker-prompt'
import { redactSecretLike } from '../../shared/crash-reporting/crash-report-redaction'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { isUntaggedUserMessage } from './bot-turn-rows'

export function privateMemoryText(message: AgentJournalMessageItem): string | null {
  if (
    !isUntaggedUserMessage(message) ||
    message.typedBy?.by !== 'host' ||
    message.asker ||
    message.automationRun ||
    message.quoted?.length ||
    message.blocks.some((block) => block.type !== 'text')
  ) {
    return null
  }
  const text = message.blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
    .trim()
  return text ? sliceAtCodeUnitLimit(redactSecretLike(text), 8000) : null
}

export function chatMemoryText(message: AgentJournalMessageItem): string | null {
  if (
    message.role !== 'user' ||
    message.from ||
    message.memorySource ||
    message.automationRun ||
    message.blocks.some((block) => block.type !== 'text')
  ) {
    return null
  }
  const textBlocks = message.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
  const hostTyped =
    isUntaggedUserMessage(message) &&
    (message.typedBy?.by === 'host' || message.typedBy?.by === 'device')
  if (hostTyped) {
    if (message.quoted?.length) {
      return null
    }
    const text = textBlocks.join('\n').trim()
    return text ? sliceAtCodeUnitLimit(redactSecretLike(text), 8000) : null
  }
  if (message.origin !== 'connector' || !message.asker) {
    return null
  }
  const prompt = textBlocks.at(-1)
  const text = prompt ? connectorMessageShownText(prompt)?.trim() : undefined
  return text ? sliceAtCodeUnitLimit(redactSecretLike(text), 8000) : null
}
