import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../../shared/native-chat/native-chat-types'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { extractString } from '../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { timestampMs } from '../../ai-vault/parsing/session-record-time'
import { stripGrokUserQueryEnvelope } from '../../ai-vault/scanners/grok/session-scanner-grok-user-text'
import { blockText, claudeContentBlocks, toolResultOutput } from './transcript-record-blocks'
import { AGENT_SESSION_PASTED_IMAGE_SUFFIX_SOURCE } from '../../../shared/agent-session/agent-session-attachments'

export function decodeGrokTranscriptLine(
  line: string,
  fallbackId: string
): NativeChatMessage | null {
  const record = parseJsonObject(line)
  if (!record) {
    return null
  }
  // Grok 2.0 agent-host rows have no `type`; they carry `role` and nest content under `message`.
  const message = record.type === undefined ? asRecord(record.message) : undefined
  const role = message ? extractString(record.role) : undefined
  const type = extractString(record.type) ?? (role === 'user' || role === 'assistant' ? role : null)
  if (!type) {
    return null
  }
  const body = message ?? record
  const timestamp = parseTimestamp(record.timestamp)
  const recordId = extractString(record.id)
  // Position-prefix every ID: missing timestamps and IDs otherwise lose transcript order.
  const id = recordId ? `${fallbackId}:${recordId}` : fallbackId

  if (type === 'user' || type === 'assistant') {
    // Bootstrap context also uses user rows; only actual prompts belong in the timeline.
    if (
      type === 'user' &&
      (hasNonEmptySyntheticReason(record) || isGrokBootstrapContext(body.content))
    ) {
      return null
    }
    const rawBlocks = claudeContentBlocks(body.content)
    const blocks = type === 'user' ? rawBlocks.flatMap(normalizeGrokUserQueryBlock) : rawBlocks
    if (blocks.length === 0) {
      const toolBlocks = grokToolCallBlocks(body.tool_calls)
      if (toolBlocks.length === 0) {
        return null
      }
      return { id, role: 'assistant', blocks: toolBlocks, timestamp, source: 'transcript' }
    }
    if (type === 'assistant') {
      const toolBlocks = grokToolCallBlocks(body.tool_calls)
      return {
        id,
        role: 'assistant',
        blocks: [...blocks, ...toolBlocks],
        timestamp,
        source: 'transcript'
      }
    }
    return { id, role: 'user', blocks, timestamp, source: 'transcript' }
  }

  if (type === 'reasoning') {
    const text =
      blockText(record.text) ??
      grokSummaryText(record.summary) ??
      blockText(asRecord(record.content)?.text)
    if (!text?.trim()) {
      return null
    }
    return {
      id,
      role: 'reasoning',
      blocks: [{ type: 'text', text }],
      timestamp,
      source: 'transcript'
    }
  }

  if (type === 'backend_tool_call' || type === 'tool_call') {
    const name =
      extractString(asRecord(record.kind)?.tool_type) ??
      extractString(record.name) ??
      extractString(record.tool) ??
      'tool'
    const callId = extractString(record.id) ?? extractString(record.tool_call_id)
    return {
      id,
      role: 'assistant',
      blocks: [
        {
          type: 'tool-call',
          name,
          input: record.kind ?? record.arguments ?? record.input,
          ...(callId ? { callId } : {})
        }
      ],
      timestamp,
      source: 'transcript'
    }
  }

  if (type === 'tool_result') {
    const output = toolResultOutput(record.content ?? record.output ?? record.result)
    const callId = extractString(record.tool_call_id) ?? extractString(record.tool_use_id)
    return {
      id,
      role: 'tool',
      blocks: [
        {
          type: 'tool-result',
          output,
          ...(callId ? { callId } : {}),
          ...(grokToolFailed(record, output) ? { isError: true } : {})
        }
      ],
      timestamp,
      source: 'transcript'
    }
  }

  return null
}

function grokToolCallBlocks(value: unknown): NativeChatBlock[] {
  if (!Array.isArray(value)) {
    return []
  }
  const blocks: NativeChatBlock[] = []
  for (const item of value) {
    const record = asRecord(item)
    if (!record) {
      continue
    }
    const name = extractString(record.name) ?? extractString(record.tool) ?? 'tool'
    const callId = extractString(record.id)
    let input: unknown = record.arguments ?? record.input ?? record.args
    if (typeof input === 'string') {
      try {
        input = JSON.parse(input)
      } catch {
        // Preserve unparseable arguments as text.
      }
    }
    blocks.push({ type: 'tool-call', name, input, ...(callId ? { callId } : {}) })
  }
  return blocks
}

function grokToolFailed(record: Record<string, unknown>, output: string): boolean {
  return (
    record.is_error === true || record.isError === true || /^Tool `[^`]+` failed\b/.test(output)
  )
}

function grokSummaryText(value: unknown): string | null {
  if (typeof value === 'string') {
    return blockText(value)
  }
  if (!Array.isArray(value)) {
    return null
  }
  const parts: string[] = []
  for (const item of value) {
    const record = asRecord(item)
    const text = blockText(record?.text) ?? blockText(record?.summary_text)
    if (text) {
      parts.push(text)
    }
  }
  return parts.length > 0 ? parts.join('\n') : null
}

function hasNonEmptySyntheticReason(record: Record<string, unknown>): boolean {
  return typeof record.synthetic_reason === 'string' && record.synthetic_reason.trim().length > 0
}

function isGrokBootstrapContext(content: unknown): boolean {
  const text = standaloneTextContent(content)
  if (!text) {
    return false
  }
  const normalized = text.trim().toLowerCase()
  if (!normalized.startsWith('<user_info>')) {
    return false
  }
  const userInfoEnd = normalized.indexOf('</user_info>')
  if (userInfoEnd === -1) {
    return false
  }
  // Strip only known bootstrap envelopes; genuine prompts may mention the same tags.
  let remainder = normalized.slice(userInfoEnd + '</user_info>'.length).trim()
  while (remainder.length > 0) {
    const section = GROK_BOOTSTRAP_SECTIONS.find((name) => remainder.startsWith(`<${name}>`))
    const sectionEnd = section ? remainder.indexOf(`</${section}>`) : -1
    if (!section || sectionEnd === -1) {
      return false
    }
    remainder = remainder.slice(sectionEnd + `</${section}>`.length).trim()
  }
  return true
}

const GROK_BOOTSTRAP_SECTIONS = ['git_status', 'rules']

function standaloneTextContent(content: unknown): string | null {
  if (typeof content === 'string') {
    return content
  }
  if (!Array.isArray(content) || content.length !== 1) {
    return null
  }
  const block = asRecord(content[0])
  return block?.type === 'text' ? (extractString(block.text) ?? null) : null
}

function normalizeGrokUserQueryBlock(block: NativeChatBlock): NativeChatBlock[] {
  if (block.type !== 'text') {
    return [block]
  }
  const stripped = stripGrokUserQueryEnvelope(block.text)
  if (!stripped.trim()) {
    return []
  }
  const pastedImage = splitGrokPastedImageQuery(stripped)
  if (!pastedImage) {
    return [stripped === block.text ? block : { type: 'text', text: stripped }]
  }
  return [
    { type: 'image-ref', path: pastedImage.path },
    ...(pastedImage.query ? [{ type: 'text' as const, text: pastedImage.query }] : [])
  ]
}

const GROK_PASTED_IMAGE_QUERY = new RegExp(
  String.raw`^((?:[a-z]:[\\/]|\/|[\\/]{2}[^\\/\r\n]+[\\/][^\\/\r\n]+[\\/])(?:.*?[\\/])?orca-paste-[^\\/\r\n]+?` +
    AGENT_SESSION_PASTED_IMAGE_SUFFIX_SOURCE +
    String.raw`)([\s\S]*)$`,
  'i'
)

function splitGrokPastedImageQuery(text: string): { path: string; query: string } | null {
  // Grok 0.2.93 concatenates clipboard temp paths with prompts; recover the attachment separately.
  const match = text.match(GROK_PASTED_IMAGE_QUERY)
  if (!match?.[1]) {
    return null
  }
  return { path: match[1], query: (match[2] ?? '').trim() }
}

function parseTimestamp(value: unknown): number | null {
  const parsed = timestampMs(value)
  return Number.isFinite(parsed) ? parsed : null
}
