import { extractString } from '../../../../text/trimmed-string'
import { isPlainRecord } from '../../../../validation/plain-record'
import { isNonEmptyString } from '../../../../validation/non-empty-string'

type ClaudeToolUseContent = Record<string, unknown> &
  ({ type: 'tool_use' } | { id: string; name: string; input: unknown })
type ClaudeToolResultContent = Record<string, unknown> &
  ({ type: 'tool_result' } | { tool_use_id: string })

export function isClaudeToolUseContent(value: unknown): value is ClaudeToolUseContent {
  return (
    isPlainRecord(value) &&
    (value.type === 'tool_use' ||
      (isNonEmptyString(value.id) && isNonEmptyString(value.name) && 'input' in value))
  )
}

export function isClaudeToolResultContent(value: unknown): value is ClaudeToolResultContent {
  return (
    isPlainRecord(value) && (value.type === 'tool_result' || isNonEmptyString(value.tool_use_id))
  )
}

export function claudeToolReferenceName(part: Record<string, unknown> | null): string | null {
  return part?.type === 'tool_reference' ? extractString(part.tool_name) : null
}

export function claudeToolResultFailed(value: Record<string, unknown>): boolean {
  const content = value.content
  return (
    value.is_error === true ||
    (isPlainRecord(content) && typeof content.type === 'string' && content.type.endsWith('_error'))
  )
}

export function* claudeToolResultTextParts(content: unknown): Generator<string> {
  const parts = Array.isArray(content) ? content : [content]
  for (const part of parts) {
    if (typeof part === 'string') {
      yield part
    } else if (part !== undefined && part !== null) {
      const text = isPlainRecord(part) ? (part.text ?? part.content) : undefined
      yield typeof text === 'string' ? text : JSON.stringify(part)
    }
  }
}

export function claudeToolResultText(content: unknown): string {
  return [...claudeToolResultTextParts(content)].join('\n')
}
