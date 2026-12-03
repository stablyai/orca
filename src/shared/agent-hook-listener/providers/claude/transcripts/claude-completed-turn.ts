import { isClaudeToolResultContent } from './claude-tool-content'

const NOT_A_PROMPT = /^\s*<[a-z][\w-]*[\s>]|^\[Request interrupted by user/

/** A real prompt or a finished, non-error reply: the old session went on after any older pointer. */
export function isCompletedClaudeTurn(record: Record<string, unknown>): boolean {
  const message = record.message
  const fields =
    typeof message === 'object' && message !== null && !Array.isArray(message)
      ? Object.fromEntries(Object.entries(message))
      : {}
  if (record.type === 'assistant') {
    return record.isApiErrorMessage !== true && typeof fields.stop_reason === 'string'
  }
  if (record.type !== 'user' || record.isMeta === true || record.isCompactSummary === true) {
    return false
  }
  const content: unknown = fields.content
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
