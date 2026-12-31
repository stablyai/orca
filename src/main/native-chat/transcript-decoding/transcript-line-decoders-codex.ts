import {
  NATIVE_CHAT_INTERRUPTED_STATUS_TEXT,
  type NativeChatBlock,
  type NativeChatMessage
} from '#shared/native-chat/native-chat-types'
import { NATIVE_CHAT_NOTICE_COPY } from '#shared/native-chat/transcript/notices/native-chat-notice'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { extractString } from '#shared/text/trimmed-string'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { timestampMs } from '../../ai-vault/parsing/session-record-time'
import { blockText, claudeContentBlocks, toolResultOutput } from './transcript-record-blocks'
import { providerDiagnostic } from '#shared/agent-session/failures/agent-session-failure'
import { readCodexErrorMessage } from '../../codex/app-server/codex-structured-thread-facts'
import { redactCodexCommand } from '../../codex/history/rollouts/codex-command-presentation'
import { CODEX_EVENT_TURN_ABORTED, CODEX_EVENT_TURN_COMPLETE } from './transcript-turn-markers'
import { codexCompletedItemMessage, codexGeneratedImage } from './codex-completed-item-message'
import { formatCodexQuestionReplyBlocks } from '#shared/native-chat/transcript/codex-question-reply'
import { isOrphanCodexToolOutput } from '../../codex/history/rollouts/codex-rollout-response-item-sanitize'

/** Paginated completed items own visible messages; response tools retain their legacy format. */
export function isCodexVisibleHistoryRecord(
  record: Record<string, unknown> | null,
  paginated: boolean
): boolean {
  const type = paginated ? asRecord(record?.payload)?.type : undefined
  return (
    !paginated ||
    !(
      (record?.type === 'response_item' &&
        (type === 'message' || type === 'reasoning' || type === 'image_generation_call')) ||
      (record?.type === 'event_msg' && (type === 'user_message' || type === 'agent_message'))
    )
  )
}

export function decodeCodexTranscriptLine(
  line: string,
  fallbackId: string,
  options?: { historyImport: true }
): NativeChatMessage | null {
  const record = parseJsonObject(line)
  if (!record) {
    return null
  }
  const payload = asRecord(record.payload)
  if (!payload) {
    const id = extractString(record.id) ?? fallbackId
    return codexUnwrappedResponseItem(record, id, parseTimestamp(record.timestamp))
  }
  const timestamp = parseTimestamp(record.timestamp)
  const baseId = extractString(payload.id) ?? fallbackId

  if (record.type === 'response_item') {
    // Paginated rollouts (records carry an ordinal) show the completed item instead.
    if (payload.type === 'image_generation_call' && typeof record.ordinal === 'number') {
      return null
    }
    return codexResponseItem(payload, baseId, timestamp)
  }
  if (record.type === 'event_msg') {
    return codexEventMessage(payload, baseId, timestamp, options?.historyImport === true)
  }
  return null
}

function codexUnwrappedResponseItem(
  record: Record<string, unknown>,
  id: string,
  timestamp: number | null
): NativeChatMessage | null {
  if (record.type !== 'message') {
    return codexResponseItem(record, id, timestamp)
  }
  const role = record.role === 'assistant' ? 'assistant' : record.role === 'user' ? 'user' : null
  const decodedBlocks = codexTurnItemBlocks(record.content)
  const blocks =
    role === 'user'
      ? formatCodexQuestionReplyBlocks(decodedBlocks.filter((block) => !isSkillContext(block)))
      : decodedBlocks
  return role && blocks.length > 0 ? { id, role, blocks, timestamp, source: 'transcript' } : null
}

function codexResponseItem(
  payload: Record<string, unknown>,
  id: string,
  timestamp: number | null
): NativeChatMessage | null {
  if (payload.type === 'message') {
    const role =
      payload.role === 'assistant' ? 'assistant' : payload.role === 'user' ? 'user' : null
    if (!role) {
      return null
    }
    const decodedBlocks = claudeContentBlocks(payload.content)
    const blocks =
      role === 'user'
        ? formatCodexQuestionReplyBlocks(decodedBlocks.filter((block) => !isSkillContext(block)))
        : decodedBlocks
    if (blocks.length === 0) {
      return null
    }
    return { id, role, blocks, timestamp, source: 'transcript' }
  }
  if (payload.type === 'reasoning') {
    const text = blockText(payload.text) ?? codexSummaryText(payload.summary)
    if (!text) {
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
  if (
    payload.type === 'function_call' ||
    payload.type === 'local_shell_call' ||
    payload.type === 'custom_tool_call'
  ) {
    const name = extractString(payload.name) ?? 'tool'
    const callId = extractString(payload.call_id)
    return {
      id,
      role: 'assistant',
      blocks: [
        { type: 'tool-call', name, input: codexCallInput(payload), ...(callId ? { callId } : {}) }
      ],
      timestamp,
      source: 'transcript'
    }
  }
  if (payload.type === 'image_generation_call') {
    return codexGeneratedImage({ ...payload, type: 'ImageGeneration' }, id, timestamp)
  }
  if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') {
    if (isOrphanCodexToolOutput(payload)) {
      return null
    }
    return {
      id,
      role: 'tool',
      blocks: [codexToolResult(payload)],
      timestamp,
      source: 'transcript'
    }
  }
  return null
}

// Explicit skill expansions are model context, not the user's recorded prompt.
function isSkillContext(block: NativeChatBlock): boolean {
  return block.type === 'text' && block.text.trimStart().slice(0, 7).toLowerCase() === '<skill>'
}

function codexEventMessage(
  payload: Record<string, unknown>,
  id: string,
  timestamp: number | null,
  historyImport: boolean
): NativeChatMessage | null {
  if (payload.type === CODEX_EVENT_TURN_COMPLETE && !historyImport) {
    const message = readCodexErrorMessage(payload)
    const text = message && providerDiagnostic(redactCodexCommand(message), 'person')?.text
    if (!text) {
      return null
    }
    return {
      id,
      role: 'system',
      blocks: [{ type: 'text', text, tone: 'error' }],
      timestamp,
      source: 'transcript'
    }
  }
  if (payload.type === CODEX_EVENT_TURN_ABORTED) {
    return {
      id,
      role: 'system',
      blocks: [{ type: 'text', text: NATIVE_CHAT_INTERRUPTED_STATUS_TEXT }],
      timestamp,
      source: 'transcript'
    }
  }
  // Legacy rollouts persist this event; paginated rollouts persist a ContextCompaction item instead.
  if (payload.type === 'context_compacted') {
    return codexCompactionMarker(id, timestamp)
  }
  if (payload.type === 'item_completed') {
    return codexCompletedTurnItem(payload, id, timestamp, historyImport)
  }
  if (payload.type === 'user_message') {
    const localImages: unknown[] = Array.isArray(payload.local_images) ? payload.local_images : []
    const blocks = formatCodexQuestionReplyBlocks(
      codexTurnItemBlocks([
        ...localImages.map((path) => ({ type: 'local_image', path })),
        { type: 'text', text: payload.message }
      ])
    )
    return blocks.length > 0 ? { id, role: 'user', blocks, timestamp, source: 'transcript' } : null
  }
  if (payload.type === 'agent_message') {
    const text = blockText(payload.message)
    return text
      ? { id, role: 'assistant', blocks: [{ type: 'text', text }], timestamp, source: 'transcript' }
      : null
  }
  return null
}

function codexCompletedTurnItem(
  payload: Record<string, unknown>,
  fallbackId: string,
  timestamp: number | null,
  historyImport: boolean
): NativeChatMessage | null {
  const item = asRecord(payload.item)
  if (!item) {
    return null
  }
  const id = extractString(item.id) ?? fallbackId
  if (historyImport && item.type === 'Reasoning') {
    return codexResponseItem(
      {
        type: 'reasoning',
        text: codexSummaryText(item.summary_text) ?? codexSummaryText(item.raw_content)
      },
      id,
      timestamp
    )
  }
  if (item.type === 'ContextCompaction') {
    return codexCompactionMarker(id, timestamp)
  }
  if (item.type === 'ImageGeneration' || item.kind === 'image_gen.generation') {
    return codexGeneratedImage(item, id, timestamp)
  }
  const blocks = codexTurnItemBlocks(item.content)
  if (blocks.length === 0) {
    return historyImport ? null : codexCompletedItemMessage(item, id, timestamp)
  }
  if (item.type === 'UserMessage' || item.type === 'user_message') {
    return {
      id,
      role: 'user',
      blocks: formatCodexQuestionReplyBlocks(blocks),
      timestamp,
      source: 'transcript'
    }
  }
  if (item.type === 'AgentMessage' || item.type === 'agent_message') {
    return { id, role: 'assistant', blocks, timestamp, source: 'transcript' }
  }
  return null
}

function codexCompactionMarker(id: string, timestamp: number | null): NativeChatMessage {
  return {
    id,
    role: 'system',
    blocks: [
      { type: 'text', text: NATIVE_CHAT_NOTICE_COPY.compaction, presentation: 'compaction' }
    ],
    timestamp,
    source: 'transcript'
  }
}

function codexTurnItemBlocks(content: unknown): NativeChatBlock[] {
  if (!Array.isArray(content)) {
    return []
  }
  const blocks: NativeChatBlock[] = []
  for (const value of content) {
    const item = asRecord(value)
    if (!item) {
      continue
    }
    if (
      item.type === 'text' ||
      item.type === 'Text' ||
      item.type === 'input_text' ||
      item.type === 'output_text'
    ) {
      const text = blockText(item.text)
      if (text) {
        blocks.push({ type: 'text', text })
      }
      continue
    }
    if (item.type === 'image' || item.type === 'Image' || item.type === 'input_image') {
      const url = extractString(item.image_url) ?? extractString(item.url)
      blocks.push(url ? { type: 'image-ref', url } : { type: 'image-ref' })
      continue
    }
    if (item.type === 'local_image' || item.type === 'LocalImage') {
      const path = extractString(item.path)
      if (path) {
        blocks.push({ type: 'image-ref', path })
      }
    }
  }
  return blocks
}

/** Preserve raw argument shape for all consumers; callers needing structure decode it themselves. */
function codexCallInput(payload: Record<string, unknown>): unknown {
  if (payload.arguments !== undefined) {
    return payload.arguments
  }
  return payload.input ?? payload.action ?? null
}

// Only the direct command's header carries its status. The same words in stdout are just output.
const FAILED_COMMAND =
  /^Chunk ID: [\da-f]+\nWall time: \d+(?:\.\d+)? seconds\nProcess exited with code -?[1-9]\d*\n(?:Original token count: \d+\n)?Output:\n/

// Codex's shell_command results use this other header.
const FAILED_SHELL_COMMAND =
  /^Exit code: -?[1-9]\d*\nWall time: \d+(?:\.\d+)? seconds\n(?:Total output lines: \d+\n)?Output:\n/

function codexToolResult(payload: Record<string, unknown>): NativeChatBlock {
  const { output } = payload
  const callId = extractString(payload.call_id)
  const record = asRecord(output)
  const isError =
    record?.success === false ||
    record?.is_error === true ||
    (payload.type === 'function_call_output' &&
      typeof output === 'string' &&
      (FAILED_COMMAND.test(output) || FAILED_SHELL_COMMAND.test(output)))
  return {
    type: 'tool-result',
    output: toolResultOutput(record?.content ?? record?.output ?? output),
    ...(callId ? { callId } : {}),
    ...(isError ? { isError: true } : {})
  }
}

function codexSummaryText(summary: unknown): string | null {
  if (!Array.isArray(summary)) {
    return null
  }
  const parts: string[] = []
  for (const item of summary) {
    const text = blockText(asRecord(item)?.text) ?? blockText(item)
    if (text) {
      parts.push(text)
    }
  }
  return parts.length ? parts.join('\n') : null
}

function parseTimestamp(value: unknown): number | null {
  const parsed = timestampMs(value)
  return Number.isFinite(parsed) ? parsed : null
}
