// OMP history is a tree, but this stateless decoder renders file order, including abandoned branches.
// Correct branch selection requires state across records.

import {
  NATIVE_CHAT_INTERRUPTED_STATUS_TEXT,
  type NativeChatBlock,
  type NativeChatMessage
} from '../../../shared/native-chat/native-chat-types'
import type { AgentSessionTokenUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { PI_REASONING_PRESENTATION } from '../../../shared/native-chat/transcript/messages/native-chat-imported-reasoning'
import { NATIVE_CHAT_ADVISOR_PRESENTATION } from '../../../shared/native-chat/transcript/notices/native-chat-notice'
import { buildImageDataUri } from '../../../shared/file-preview/image-data-uri'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { extractString } from '../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { timestampMs } from '../../ai-vault/parsing/session-record-time'
import { toolResultOutput } from './transcript-record-blocks'
import { agentSessionCompactionRow } from '../../../shared/agent-session/conversation-context/agent-session-compaction'
import { structuredAgentSessionStatusBlock } from '../../../shared/agent-session/view/structured-agent-session-status-block'
import { agentSessionReplyBoundaryBody } from '../agent-session-journal/item-lifecycle/journal-payload-bounds'

const OMP_TODO_REMINDER_PREFIX =
  /^<system-reminder>\nYou stopped with \d+ incomplete todo item\(s\):/

export function decodeOmpTranscriptLine(
  line: string,
  fallbackId: string
): NativeChatMessage | null {
  return decodeOmpRecord(parseJsonObject(line), fallbackId)
}

/** Chat reads end the reply where a todo_reminder sends OMP back to work, so the answer stays visible. */
export function decodeOmpChatTranscriptLine(
  line: string,
  fallbackId: string
): NativeChatMessage | null {
  return decodeOmpChatRecord(parseJsonObject(line), fallbackId)
}

export function decodeOmpChatRecord(
  record: Record<string, unknown> | null,
  fallbackId: string,
  markReasoning = false
): NativeChatMessage | null {
  const row = decodeOmpRecord(record, fallbackId, markReasoning)
  return row &&
    asRecord(record?.message)?.role === 'developer' &&
    isOmpTodoReminderBlocks(row.blocks)
    ? { ...row, blocks: [{ type: 'text', ...agentSessionReplyBoundaryBody() }] }
    : row
}

function decodeOmpRecord(
  record: Record<string, unknown> | null,
  fallbackId: string,
  markReasoning = false
): NativeChatMessage | null {
  if (
    !record ||
    (record.type !== 'message' && record.type !== 'custom_message' && record.type !== 'compaction')
  ) {
    return null
  }
  const id = extractString(record.id) ?? fallbackId
  const timestamp = parseTimestamp(record.timestamp)

  if (record.type === 'compaction') {
    // Compaction invalidates earlier context measurements.
    return {
      id,
      role: 'system',
      blocks: [structuredAgentSessionStatusBlock(agentSessionCompactionRow(record.tokensBefore))],
      timestamp,
      source: 'transcript'
    }
  }

  if (record.type === 'custom_message') {
    const customBlocks = displayedCustomMessageBlocks(record)
    return customBlocks.length === 0
      ? null
      : { id, role: 'system', blocks: customBlocks, timestamp, source: 'transcript' }
  }

  const message = asRecord(record.message)
  if (!message) {
    return null
  }
  const role = extractString(message.role)

  if (role === 'toolResult') {
    const callId = extractString(message.toolCallId)
    return {
      id,
      role: 'tool',
      blocks: [
        {
          type: 'tool-result',
          output: toolResultOutput(message.content),
          ...(callId ? { callId } : {}),
          ...(message.isError === true ? { isError: true } : {})
        }
      ],
      timestamp,
      source: 'transcript'
    }
  }

  if (role === 'bashExecution' || role === 'pythonExecution') {
    // Execution cells have no content array; render invocation/output as a collapsible tool turn.
    return {
      id,
      role: 'tool',
      blocks: ompExecutionBlocks(role, message),
      timestamp,
      source: 'transcript'
    }
  }

  if (role === 'fileMention') {
    // Render mentioned paths only; embedded auto-read file contents would bury the conversation.
    const paths = ompFileMentionPaths(message.files)
    return paths.length === 0
      ? null
      : {
          id,
          role: 'system',
          blocks: [{ type: 'text', text: paths.map((path) => `@${path}`).join('\n') }],
          timestamp,
          source: 'transcript'
        }
  }

  // Pre-v3 custom/hookMessage rows use the same display gate as current custom_message rows.
  if ((role === 'custom' || role === 'hookMessage') && message.display !== true) {
    return null
  }
  const blocks = ompContentBlocks(message.content, markReasoning && role === 'assistant')
  if (blocks.length === 0) {
    // Empty aborted messages still need interruption status; preserve any partial content otherwise.
    return role === 'assistant' && message.stopReason === 'aborted'
      ? {
          id,
          role: 'system',
          blocks: [{ type: 'text', text: NATIVE_CHAT_INTERRUPTED_STATUS_TEXT }],
          timestamp,
          source: 'transcript'
        }
      : null
  }
  if (role === 'assistant') {
    return {
      id,
      role: 'assistant',
      blocks,
      timestamp,
      source: 'transcript',
      ...ompServing(message)
    }
  }
  return { id, role: role === 'user' ? 'user' : 'system', blocks, timestamp, source: 'transcript' }
}

function isOmpTodoReminderBlocks(blocks: readonly NativeChatBlock[]): boolean {
  return blocks.some((block) => block.type === 'text' && OMP_TODO_REMINDER_PREFIX.test(block.text))
}

function ompServing(
  message: Record<string, unknown>
): Pick<NativeChatMessage, 'model' | 'provider' | 'usage'> {
  const model = extractString(message.model)
  const provider = extractString(message.provider)
  // Match OMP’s context gauge, which excludes failed/aborted reply accounting.
  const usage =
    message.stopReason === 'aborted' || message.stopReason === 'error'
      ? null
      : ompTokenUsage(message.usage)
  return {
    ...(model ? { model } : {}),
    ...(provider ? { provider } : {}),
    ...(usage ? { usage } : {})
  }
}

function ompTokenUsage(value: unknown): AgentSessionTokenUsage | null {
  const usage = asRecord(value)
  if (!usage) {
    return null
  }
  return {
    inputTokens: tokenCount(usage.input),
    cacheCreationInputTokens: tokenCount(usage.cacheWrite),
    cacheReadInputTokens: tokenCount(usage.cacheRead),
    outputTokens: tokenCount(usage.output)
  }
}

function tokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function ompExecutionBlocks(
  role: 'bashExecution' | 'pythonExecution',
  message: Record<string, unknown>
): NativeChatBlock[] {
  const isBash = role === 'bashExecution'
  // Preserve whitespace meaningful in source/output; extractString trims it.
  const source = isBash ? message.command : message.code
  const output = message.output
  // JSON omits undefined exitCode on cancellation; cancelled must distinguish it from success.
  const failed =
    message.cancelled === true || (typeof message.exitCode === 'number' && message.exitCode !== 0)
  return [
    {
      type: 'tool-call',
      name: isBash ? 'bash' : 'python',
      input: typeof source === 'string' ? source : ''
    },
    {
      type: 'tool-result',
      output: typeof output === 'string' ? output : '',
      ...(failed ? { isError: true } : {})
    }
  ]
}

function ompFileMentionPaths(files: unknown): string[] {
  if (!Array.isArray(files)) {
    return []
  }
  const paths: string[] = []
  for (const file of files) {
    const path = extractString(asRecord(file)?.path)
    if (path) {
      paths.push(path)
    }
  }
  return paths
}

/** An extension's custom message, shared by OMP and Pi; undisplayed ones are hidden extension state. */
export function displayedCustomMessageBlocks(record: Record<string, unknown>): NativeChatBlock[] {
  return record.display === true ? ompCustomMessageBlocks(record) : []
}

function ompCustomMessageBlocks(record: Record<string, unknown>): NativeChatBlock[] {
  if (record.customType !== 'advisor') {
    return ompContentBlocks(record.content)
  }
  // OMP shows advisor cards from their notes; the content is the model-facing <advisory> markup.
  const notes = asRecord(record.details)?.notes
  const lines = (Array.isArray(notes) ? notes : []).flatMap((value) => {
    const entry = asRecord(value)
    const note = extractString(entry?.note)
    if (!note) {
      return []
    }
    const source = extractString(entry?.advisor) ?? 'Advisor'
    const severity = extractString(entry?.severity)
    return [`${source}${severity ? ` (${severity})` : ''}: ${note}`]
  })
  return lines.length === 0
    ? []
    : [{ type: 'text', text: lines.join('\n'), presentation: NATIVE_CHAT_ADVISOR_PRESENTATION }]
}

function ompContentBlocks(content: unknown, markReasoning = false): NativeChatBlock[] {
  if (typeof content === 'string') {
    return content.trim() ? [{ type: 'text', text: content }] : []
  }
  if (!Array.isArray(content)) {
    return []
  }
  const blocks: NativeChatBlock[] = []
  for (const item of content) {
    const block = ompContentBlock(asRecord(item), markReasoning)
    if (block) {
      blocks.push(block)
    }
  }
  return blocks
}

function ompContentBlock(
  record: Record<string, unknown> | null,
  markReasoning: boolean
): NativeChatBlock | null {
  if (!record) {
    return null
  }
  switch (record.type) {
    case 'text': {
      const text = extractString(record.text)
      return text ? { type: 'text', text } : null
    }
    case 'thinking': {
      const text = extractString(record.thinking) ?? extractString(record.text)
      return text
        ? {
            type: 'text',
            text,
            ...(markReasoning ? { presentation: PI_REASONING_PRESENTATION } : {})
          }
        : null
    }
    case 'toolCall': {
      const name = extractString(record.name) ?? 'tool'
      const callId = extractString(record.id)
      return {
        type: 'tool-call',
        name,
        input: record.arguments,
        ...(callId ? { callId } : {})
      }
    }
    case 'image': {
      const data = extractString(record.data)
      const url =
        data && !data.startsWith('blob:')
          ? buildImageDataUri(extractString(record.mimeType) ?? undefined, data)
          : null
      return url ? { type: 'image-ref', url } : null
    }
    default:
      return null
  }
}

function parseTimestamp(value: unknown): number | null {
  const parsed = timestampMs(value)
  return Number.isFinite(parsed) ? parsed : null
}
