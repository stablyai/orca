import type {
  NativeChatBlock,
  NativeChatImageRefBlock,
  NativeChatToolResultBlock
} from '../../../shared/native-chat/native-chat-types'
import { imageSourcePathFromText } from '#shared/native-chat/transcript/images/native-chat-image-transcript-markers'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { extractString } from '../../../shared/text/trimmed-string'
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
export function blockText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const lead = value.length - value.trimStart().length
  if (lead === value.length) {
    return null
  }
  const lineBreak = Math.max(
    value.lastIndexOf('\n', lead),
    value.lastIndexOf('\r', lead),
    value.lastIndexOf('\u2028', lead),
    value.lastIndexOf('\u2029', lead)
  )
  return value.slice(lineBreak + 1).trimEnd()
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
    // Why: ToolSearch results are `tool_reference` blocks that name each found tool in `tool_name`.
    const text =
      contentString(record?.text) ??
      contentString(record?.content) ??
      (record?.type === 'tool_reference' ? contentString(record.tool_name) : null)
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

// Mixed prose/markers are injected turns, never image-source companions.
export function isImageSourceRecord(blocks: NativeChatBlock[]): boolean {
  return (
    blocks.length > 0 &&
    blocks.every((block) => block.type === 'text' && imageSourcePathFromText(block.text) !== null)
  )
}
