import type {
  NativeChatBlock,
  NativeChatImageRefBlock,
  NativeChatToolResultBlock
} from '../../../shared/native-chat/native-chat-types'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { extractString } from '../../../shared/text/trimmed-string'
import { claudeNarrationBlock, isClaudeNarration } from '../../claude/transcripts/claude-narration'
import {
  isClaudeToolUseContent,
  isClaudeToolResultContent,
  claudeToolResultText,
  claudeToolResultFailed
} from '../../../shared/agent-hook-listener/providers/claude/transcripts/claude-tool-content'

/** Content whitespace is meaningful to Markdown and copied tool output. */
function contentString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

/** Keeps a text block's first-line indent; its edge blank lines would land in copied text. */
function blockText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const lead = value.length - value.trimStart().length
  if (lead === value.length) {
    return null
  }
  return (lead ? value.slice(value.lastIndexOf('\n', lead) + 1) : value).trimEnd()
}

export function toolResultOutput(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }
  if (!Array.isArray(value)) {
    const record = asRecord(value)
    if (record) {
      const text = contentString(record.text) ?? contentString(record.content)
      if (text) {
        return text
      }
    }
    return value === undefined || value === null ? '' : JSON.stringify(value)
  }
  const parts: string[] = []
  for (const item of value) {
    if (typeof item === 'string') {
      parts.push(item)
      continue
    }
    const record = asRecord(item)
    const text = contentString(record?.text) ?? contentString(record?.content)
    if (text) {
      parts.push(text)
    }
  }
  // A part's own final newline already separates it from the next.
  return parts.map((part, i) => (i && !parts[i - 1].endsWith('\n') ? `\n${part}` : part)).join('')
}

export function claudeContentBlocks(content: unknown): NativeChatBlock[] {
  if (typeof content === 'string') {
    const text = content.trim()
    return text ? [{ type: 'text', text: content }] : []
  }
  if (!Array.isArray(content)) {
    return []
  }
  const blocks: NativeChatBlock[] = []
  for (const item of content) {
    if (typeof item === 'string') {
      if (item.trim()) {
        blocks.push({ type: 'text', text: item })
      }
      continue
    }
    const record = asRecord(item)
    if (!record) {
      continue
    }
    const block = claudeContentBlock(record)
    if (block) {
      blocks.push(block)
    }
  }
  return blocks
}

export function claudeNarratedContent(
  content: unknown,
  splitReasoning: boolean
): { blocks: NativeChatBlock[]; reasoning: NativeChatBlock[] } | null {
  if (!Array.isArray(content)) {
    return null
  }
  const narration = content.map((value) => {
    const part = asRecord(value)
    return isClaudeNarration(part) ? (blockText(part?.thinking) ?? blockText(part?.text)) : null
  })
  if (!narration.some((text) => text?.trim())) {
    return null
  }
  const blocks: NativeChatBlock[] = []
  const reasoning: NativeChatBlock[] = []
  for (const [index, value] of content.entries()) {
    const text = narration[index]
    const type = asRecord(value)?.type
    if (text) {
      blocks.push(claudeNarrationBlock(text))
    } else {
      const target =
        splitReasoning && (type === 'thinking' || type === 'redacted_thinking') ? reasoning : blocks
      target.push(...claudeContentBlocks([value]))
    }
  }
  return { blocks, reasoning }
}

/** Thinking and narration also decode to text blocks, but neither is a provider text reply. */
export function claudeContentHasReplyText(content: unknown): boolean {
  if (!Array.isArray(content)) {
    return contentString(content) !== null
  }
  return content.some((part) => {
    const block = asRecord(part)
    return contentString(block?.type === 'text' ? block.text : part) !== null
  })
}

function claudeContentBlock(record: Record<string, unknown>): NativeChatBlock | null {
  switch (record.type) {
    case 'text': {
      const text = blockText(record.text)
      return text ? { type: 'text', text } : null
    }
    case 'thinking': {
      // Reasoning uses text blocks; message role carries its classification.
      const text = blockText(record.thinking) ?? blockText(record.text)
      return text ? { type: 'text', text } : null
    }
    case 'tool_use': {
      const name = extractString(record.name) ?? 'tool'
      const callId = extractString(record.id)
      return { type: 'tool-call', name, input: record.input, ...(callId ? { callId } : {}) }
    }
    case 'tool_result':
      return toolResultBlock(record)
    case 'image':
      return imageRefBlock(record)
    default: {
      if (isClaudeToolUseContent(record)) {
        return {
          type: 'tool-call',
          name: String(record.name),
          input: record.input,
          callId: String(record.id)
        }
      }
      if (isClaudeToolResultContent(record)) {
        return {
          type: 'tool-result',
          callId: String(record.tool_use_id),
          output: claudeToolResultText(record.content),
          ...(claudeToolResultFailed(record) ? { isError: true } : {})
        }
      }
      return null
    }
  }
}

function toolResultBlock(record: Record<string, unknown>): NativeChatToolResultBlock {
  const callId = extractString(record.tool_use_id)
  return {
    type: 'tool-result',
    output: toolResultOutput(record.content),
    ...(callId ? { callId } : {}),
    ...(record.is_error === true ? { isError: true } : {})
  }
}

function imageRefBlock(record: Record<string, unknown>): NativeChatImageRefBlock | null {
  const source = asRecord(record.source)
  const url = extractString(source?.url) ?? extractString(record.url)
  const path = extractString(record.path)
  const alt = extractString(record.alt) ?? undefined
  if (!url && !path) {
    return null
  }
  return {
    type: 'image-ref',
    ...(path ? { path } : {}),
    ...(url ? { url } : {}),
    ...(alt ? { alt } : {})
  }
}
