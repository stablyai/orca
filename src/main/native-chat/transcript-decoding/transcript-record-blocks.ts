import type {
  NativeChatBlock,
  NativeChatImageRefBlock,
  NativeChatMessage,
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

/** A record holding narration as the rows a live turn journals it in; null when it holds none. */
export function claudeNarratedRows(
  content: unknown
): Pick<NativeChatMessage, 'role' | 'blocks'>[] | null {
  if (!Array.isArray(content) || !content.some((part) => isClaudeNarration(asRecord(part)))) {
    return null
  }
  const rows: { kind: 'narration' | 'reasoning' | 'work'; blocks: NativeChatBlock[] }[] = []
  for (const part of content) {
    const record = asRecord(part)
    const kind = isClaudeNarration(record)
      ? 'narration'
      : record?.type === 'thinking'
        ? 'reasoning'
        : 'work'
    const blocks = claudeContentBlocks([part]).map((block) =>
      kind === 'narration' && block.type === 'text' ? claudeNarrationBlock(block.text) : block
    )
    const last = rows.at(-1)
    if (last?.kind === kind) {
      last.blocks.push(...blocks)
    } else if (blocks.length > 0) {
      rows.push({ kind, blocks })
    }
  }
  return rows.map(({ kind, blocks }) => ({
    role: kind === 'reasoning' ? 'reasoning' : 'assistant',
    blocks
  }))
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
