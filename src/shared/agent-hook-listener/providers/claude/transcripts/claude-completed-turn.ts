import { isRecord } from '../../../../agent-status/child-work/agent-status-child-work-value-guards'
import { isClaudeToolResultContent } from './claude-tool-content'
import {
  claudeMessageWithoutSyntheticText,
  isClaudeTranscriptErrorRow
} from './claude-synthetic-message'

const NOT_A_PROMPT = /^\s*<[a-z][\w-]*[\s>]|^\[Request interrupted by user/

/** A real prompt or a finished, non-error reply: the old session went on after any older pointer. */
export function isCompletedClaudeTurn(record: Record<string, unknown>): boolean {
  if (record.type === 'assistant') {
    if (isClaudeTranscriptErrorRow(record)) {
      return false
    }
    const stripped = claudeMessageWithoutSyntheticText(record)
    if (!stripped) {
      return false
    }
    const stopReason = isRecord(stripped.message) ? stripped.message.stop_reason : undefined
    return typeof stopReason === 'string'
  }
  if (record.type !== 'user' || record.isMeta === true || record.isCompactSummary === true) {
    return false
  }
  const content: unknown = isRecord(record.message) ? record.message.content : undefined
  const texts: unknown[] = typeof content === 'string' ? [content] : []
  if (Array.isArray(content)) {
    if (content.some(isClaudeToolResultContent)) {
      return false
    }
    texts.push(...content.filter((block) => block?.type === 'text').map((block) => block.text))
  }
  return texts.some(
    (text) => typeof text === 'string' && text.trim() !== '' && !NOT_A_PROMPT.test(text)
  )
}
