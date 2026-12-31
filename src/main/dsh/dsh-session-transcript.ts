import type { NativeChatBlock, NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { DSH_MAX_SUPPORTED_SESSION_FORMAT_VERSION } from '#shared/dsh-session-log'
import { extractString } from '#shared/text/trimmed-string'
import { parseJsonObject } from '../ai-vault/parsing/session-json-object'
import { asRecord } from '../ai-vault/parsing/session-record-fields'
import { numberValue } from '../ai-vault/parsing/session-scanner-token-values'
import {
  blockText,
  toolResultOutput
} from '../native-chat/transcript-decoding/transcript-record-blocks'

export type DshSessionHeader = {
  version: number
  id: string | null
  cwd: string | null
  createdAt: number | null
  subagent: boolean
}

export type DshDecodedTranscriptEvent =
  | { kind: 'header'; header: DshSessionHeader }
  | { kind: 'title'; title: string; isFallback: boolean; timestamp: number | null }
  | {
      kind: 'user'
      recordId: string
      text: string
      timestamp: number | null
      message: NativeChatMessage
    }
  | {
      kind: 'assistant'
      recordId: string
      text: string
      model: string | null
      totalTokens: number
      timestamp: number | null
      message: NativeChatMessage
    }
  | {
      kind: 'tool-call'
      recordId: string
      callId: string
      scopedCallId: string
      name: string
      input: string
      timestamp: number | null
      message: NativeChatMessage
    }
  | {
      kind: 'tool-result'
      recordId: string
      callId: string
      scopedCallId: string
      output: string
      isError: boolean
      timestamp: number | null
      message: NativeChatMessage
    }
  | {
      kind: 'job-registered'
      recordId: string
      jobId: string
      jobKind: string | null
      label: string | null
      startedAt: number | null
      callId: string | null
      timestamp: number | null
    }
  | {
      kind: 'job-settled'
      recordId: string
      jobId: string
      jobKind: string | null
      label: string | null
      status: string
      detail: string | null
      startedAt: number | null
      finishedAt: number | null
      timestamp: number | null
    }
  | {
      kind: 'job-notice'
      recordId: string
      text: string
      timestamp: number | null
    }

const finiteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

/** Ordinary forks may carry `parentSession`; only `origin: 'subagent'` or positive `delegationDepth` proves a subagent child. */
export function isDshSubagentHeader(record: Record<string, unknown>): boolean {
  return (
    record.origin === 'subagent' ||
    (typeof record.delegationDepth === 'number' && record.delegationDepth > 0)
  )
}

export function parseDshSessionHeader(record: Record<string, unknown>): DshSessionHeader | null {
  if (record.type !== 'session') {
    return null
  }
  return {
    version: finiteNumber(record.version) ?? 0,
    id: extractString(record.id),
    cwd: extractString(record.cwd),
    createdAt: finiteNumber(record.createdAt),
    subagent: isDshSubagentHeader(record)
  }
}

export function isSupportedDshSessionVersion(version: number): boolean {
  return (
    Number.isSafeInteger(version) &&
    version >= 0 &&
    version <= DSH_MAX_SUPPORTED_SESSION_FORMAT_VERSION
  )
}

function extractTextPartsFromDshContent(content: unknown, allowInputText: boolean): string[] {
  if (typeof content === 'string') {
    return content ? [content] : []
  }
  if (!Array.isArray(content)) {
    return []
  }
  const parts: string[] = []
  for (const item of content) {
    if (allowInputText && typeof item === 'string') {
      parts.push(item)
      continue
    }
    const block = asRecord(item)
    const type = extractString(block?.type)
    if (
      block &&
      (type === 'text' || type === 'output_text' || (allowInputText && type === 'input_text')) &&
      typeof block.text === 'string' &&
      block.text
    ) {
      parts.push(block.text)
    }
  }
  return parts
}

function extractAssistantBlocks(content: unknown): { blocks: NativeChatBlock[]; text: string } {
  const parts = extractTextPartsFromDshContent(content, false)
  const blocks: NativeChatBlock[] = parts.map((text) => ({ type: 'text', text }))
  return { blocks, text: parts.join('\n').trim() }
}

function dshTokenUsageTotal(usage: unknown): number {
  const record = asRecord(usage)
  if (!record) {
    return 0
  }
  const total = numberValue(record.totalTokens ?? record.total_tokens)
  if (total > 0) {
    return total
  }
  return (
    numberValue(record.inputTokens ?? record.input_tokens) +
    numberValue(record.outputTokens ?? record.output_tokens) +
    numberValue(
      record.cacheReadTokens ?? record.cachedInputTokens ?? record.cache_read_input_tokens
    ) +
    numberValue(record.cacheWriteTokens ?? record.cache_creation_input_tokens)
  )
}

function dshModelLabel(source: Record<string, unknown> | null): string | null {
  const model = extractString(source?.model)
  if (!model) {
    return null
  }
  const provider = extractString(source?.provider)
  return provider ? `${provider}/${model}` : model
}

function makeTranscriptMessage(
  id: string,
  role: NativeChatMessage['role'],
  timestamp: number | null,
  blocks: NativeChatBlock[],
  model?: string | null
): NativeChatMessage {
  return { id, role, timestamp, source: 'transcript', ...(model ? { model } : {}), blocks }
}

function dshRecordId(
  record: Record<string, unknown>,
  data: Record<string, unknown>,
  fallback: string
): string {
  const explicitId = extractString(data.id) ?? extractString(asRecord(data.message)?.id)
  if (explicitId) {
    return explicitId
  }
  const seq = finiteNumber(record.seq)
  return seq !== null ? `dsh-seq-${seq}` : fallback
}

// DSH pairs tool IDs within an assistant step. Another step can reuse an unanswered ID.
function stepCallId(data: Record<string, unknown>, id: string): string {
  if (typeof data.turn === 'number' && typeof data.step === 'number') {
    return `dsh:${data.turn}:${data.step}:${id}`
  }
  return id.startsWith('dsh:') ? `dsh:raw:${id}` : id
}

export function decodeDshTranscriptEvent(
  line: string,
  fallbackId: string
): DshDecodedTranscriptEvent | null {
  const record = parseJsonObject(line)
  if (!record) {
    return null
  }
  const type = extractString(record.type)
  if (type === 'session') {
    const header = parseDshSessionHeader(record)
    return header ? { kind: 'header', header } : null
  }
  const data = asRecord(record.data)
  if (!data) {
    return null
  }
  const timestamp = finiteNumber(record.time)

  if (type === 'session/title') {
    const title = extractString(data.title)
    if (!title) {
      return null
    }
    return {
      kind: 'title',
      title,
      isFallback: extractString(asRecord(data.source)?.kind) === 'fallback',
      timestamp
    }
  }

  if (type === 'user/message') {
    // Exclude synthetic context/instructions/skill injections; count only direct user prompts.
    const sourceKind = extractString(asRecord(data.source)?.kind)
    const text = blockText(extractTextPartsFromDshContent(data.content, true).join('\n'))
    if (!text) {
      return null
    }
    if (sourceKind === 'tool-jobs') {
      return {
        kind: 'job-notice',
        recordId: dshRecordId(record, data, fallbackId),
        text,
        timestamp
      }
    }
    if (sourceKind !== null && sourceKind !== 'user') {
      return null
    }
    const recordId = dshRecordId(record, data, fallbackId)
    return {
      kind: 'user',
      recordId,
      text,
      timestamp,
      message: makeTranscriptMessage(recordId, 'user', timestamp, [{ type: 'text', text }])
    }
  }

  if (type === 'job/registered') {
    const jobId = extractString(data.jobId)
    if (!jobId) {
      return null
    }
    const toolCall = asRecord(data.toolCall)
    return {
      kind: 'job-registered',
      recordId: dshRecordId(record, data, `dsh-job-registered-${jobId}`),
      jobId,
      jobKind: extractString(data.kind),
      label: extractString(data.label),
      startedAt: finiteNumber(data.startedAt),
      callId: extractString(toolCall?.callId),
      timestamp
    }
  }

  if (type === 'job/settled') {
    const jobId = extractString(data.jobId)
    const status = extractString(data.status)
    if (!jobId || !status) {
      return null
    }
    return {
      kind: 'job-settled',
      recordId: dshRecordId(record, data, `dsh-job-settled-${jobId}`),
      jobId,
      jobKind: extractString(data.kind),
      label: extractString(data.label),
      status,
      detail: extractString(data.detail),
      startedAt: finiteNumber(data.startedAt),
      finishedAt: finiteNumber(data.finishedAt),
      timestamp
    }
  }

  if (type === 'assistant/message') {
    const msg = asRecord(data.message)
    if (!msg) {
      return null
    }
    const { blocks, text } = extractAssistantBlocks(msg.content)
    const model = dshModelLabel(asRecord(msg.source))
    const totalTokens = dshTokenUsageTotal(data.usage)
    if (blocks.length === 0 && totalTokens === 0 && !model) {
      return null
    }
    const recordId = dshRecordId(record, data, fallbackId)
    const messageBlocks: NativeChatBlock[] =
      blocks.length > 0 ? blocks : text ? [{ type: 'text', text }] : []
    return {
      kind: 'assistant',
      recordId,
      text,
      model,
      totalTokens,
      timestamp,
      message: makeTranscriptMessage(recordId, 'assistant', timestamp, messageBlocks, model)
    }
  }

  if (type === 'tool/call') {
    const callId = extractString(data.callId)
    const name = extractString(data.name)
    if (!callId || !name) {
      return null
    }
    const scopedCallId = stepCallId(data, callId)
    const input = typeof data.arguments === 'string' ? data.arguments : ''
    const recordId = dshRecordId(record, data, `dsh-call-${callId}`)
    return {
      kind: 'tool-call',
      recordId,
      callId,
      scopedCallId,
      name,
      input,
      timestamp,
      message: makeTranscriptMessage(recordId, 'assistant', timestamp, [
        { type: 'tool-call', callId: scopedCallId, name, input }
      ])
    }
  }

  if (type === 'tool/result') {
    const msg = asRecord(data.message)
    const callId = extractString(msg?.toolCallId)
    if (!msg || !callId) {
      return null
    }
    const scopedCallId = stepCallId(data, callId)
    const output = toolResultOutput(msg.content)
    const isError = msg.isError === true
    const recordId = dshRecordId(record, data, `dsh-result-${callId}`)
    return {
      kind: 'tool-result',
      recordId,
      callId,
      scopedCallId,
      output,
      isError,
      timestamp,
      message: makeTranscriptMessage(recordId, 'tool', timestamp, [
        { type: 'tool-result', callId: scopedCallId, output, isError }
      ])
    }
  }

  return null
}

/** Shared line decoder for journal import and worker transcript reads. */
export function decodeDshTranscriptLine(
  line: string,
  fallbackId = 'dsh-line'
): { recordId: string; message: NativeChatMessage } | null {
  const event = decodeDshTranscriptEvent(line, fallbackId)
  if (
    !event ||
    event.kind === 'header' ||
    event.kind === 'title' ||
    event.kind === 'job-registered' ||
    event.kind === 'job-settled' ||
    event.kind === 'job-notice' ||
    event.message.blocks.length === 0
  ) {
    return null
  }
  return { recordId: event.recordId, message: event.message }
}
