// OMP history is a tree, but this stateless decoder renders file order, including abandoned branches.
// Correct branch selection requires state across records.

import {
  NATIVE_CHAT_INTERRUPTED_STATUS_TEXT,
  type NativeChatBlock,
  type NativeChatMessage
} from '../../../shared/native-chat/native-chat-types'
import type { AgentSessionTokenUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { buildImageDataUri } from '../../../shared/file-preview/image-data-uri'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { extractString } from '../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { timestampMs } from '../../ai-vault/parsing/session-record-time'
import { blockText, toolResultOutput } from './transcript-record-blocks'
import { agentSessionCompactionRow } from '../../../shared/agent-session/conversation-context/agent-session-compaction'
import { structuredAgentSessionStatusBlock } from '../../../shared/agent-session/view/structured-agent-session-status-block'
import { agentSessionReplyBoundaryBody } from '../agent-session-journal/item-lifecycle/journal-payload-bounds'
import { decodeKnownCustomMessageBlocks } from './omp-custom-message-blocks'
import {
  codemodeMetadataFromResult,
  isNativeChatCodemodeToolName,
  stripCodemodeResultHeader
} from '../../../shared/native-chat/tools/native-chat-codemode'

const OMP_TODO_REMINDER_PREFIX =
  /^<system-reminder>\nYou stopped with \d+ incomplete todo item\(s\):/

export function decodeOmpTranscriptLine(
  line: string,
  fallbackId: string
): NativeChatMessage | null {
  // Worker transcript reads keep raw pi-goal prompt text rather than chat-only compact summaries.
  return decodeOmpRecord(parseJsonObject(line), fallbackId, { compactPiGoal: false })
}

/** Chat reads end the reply where a todo_reminder sends OMP back to work, so the answer stays visible. */
export function decodeOmpChatTranscriptLine(
  line: string,
  fallbackId: string
): NativeChatMessage | null {
  const record = parseJsonObject(line)
  const row = decodeOmpRecord(record, fallbackId)
  return row &&
    asRecord(record?.message)?.role === 'developer' &&
    isOmpTodoReminderBlocks(row.blocks)
    ? { ...row, blocks: [{ type: 'text', ...agentSessionReplyBoundaryBody() }] }
    : row
}

function decodeOmpRecord(
  record: Record<string, unknown> | null,
  fallbackId: string,
  customOptions?: { compactPiGoal?: boolean }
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
    const customBlocks = displayedCustomMessageBlocks(record, customOptions)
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
    const codemode = isNativeChatCodemodeToolName(message.toolName)
    const durationMs =
      typeof message.durationMs === 'number' &&
      Number.isFinite(message.durationMs) &&
      message.durationMs >= 0
        ? message.durationMs
        : undefined
    const rawOutput = toolResultOutput(message.content)
    return {
      id,
      role: 'tool',
      blocks: [
        {
          type: 'tool-result',
          output: codemode ? stripCodemodeResultHeader(rawOutput) : rawOutput,
          ...(callId ? { callId } : {}),
          ...(message.isError === true ? { isError: true } : {}),
          ...(codemode
            ? {
                codemode: codemodeMetadataFromResult({
                  details: message.details,
                  nestedCalls: message.nestedCalls,
                  durationMs
                })
              }
            : {})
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

  // Pre-v3 custom/hookMessage rows share the display gate; empty custom decodes keep legacy content.
  if (role === 'custom' || role === 'hookMessage') {
    if (message.display !== true) {
      return null
    }
    const customBlocks = decodeKnownCustomMessageBlocks(message, customOptions)
    const legacyBlocks =
      customBlocks && customBlocks.length > 0 ? customBlocks : ompContentBlocks(message.content)
    return legacyBlocks.length === 0
      ? null
      : { id, role: 'system', blocks: legacyBlocks, timestamp, source: 'transcript' }
  }
  const blocks = ompContentBlocks(message.content)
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
export function displayedCustomMessageBlocks(
  record: Record<string, unknown>,
  options?: { compactPiGoal?: boolean }
): NativeChatBlock[] {
  return record.display === true
    ? (decodeKnownCustomMessageBlocks(record, options) ?? ompContentBlocks(record.content))
    : []
}

function ompContentBlocks(content: unknown): NativeChatBlock[] {
  if (typeof content === 'string') {
    return content.trim() ? [{ type: 'text', text: content }] : []
  }
  if (!Array.isArray(content)) {
    return []
  }
  const blocks: NativeChatBlock[] = []
  for (const item of content) {
    const block = ompContentBlock(asRecord(item))
    if (block) {
      blocks.push(block)
    }
  }
  return blocks
}

function ompContentBlock(record: Record<string, unknown> | null): NativeChatBlock | null {
  if (!record) {
    return null
  }
  switch (record.type) {
    case 'text': {
      const text = blockText(record.text)
      return text ? { type: 'text', text } : null
    }
    case 'thinking': {
      const text = blockText(record.thinking) ?? blockText(record.text)
      return text ? { type: 'text', text } : null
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
