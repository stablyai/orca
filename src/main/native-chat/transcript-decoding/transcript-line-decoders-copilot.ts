import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../../shared/native-chat/native-chat-types'
import { extractString } from '../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { timestampMs } from '../../ai-vault/parsing/session-record-time'
import { toolResultOutput } from './transcript-record-blocks'

function nonBlankText(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

/** Decode one main-thread Copilot `events.jsonl` line into a chat message; skip subagent, synthetic, and lifecycle records. */
export function decodeCopilotTranscriptLine(
  line: string,
  fallbackId: string
): NativeChatMessage | null {
  const record = parseJsonObject(line)
  const type = extractString(record?.type)
  const data = asRecord(record?.data)
  if (!record || !type || !data) {
    return null
  }
  // Subagent records belong to child agent runs, not the main conversation thread.
  if (extractString(record.agentId) !== null || extractString(data.parentToolCallId) !== null) {
    return null
  }
  const timestamp = parseTimestamp(record.timestamp)
  const recordId = extractString(record.id)
  const id = recordId ? `${fallbackId}:${recordId}` : fallbackId

  if (type === 'user.message') {
    const source = extractString(data.source)
    // Skip subagent prompts (`agent-*`) and synthetic context turns with empty content (`memory`, `autopilot`).
    if (source?.startsWith('agent-')) {
      return null
    }
    const text = nonBlankText(data.content)
    if (!text) {
      return null
    }
    return {
      id,
      role: 'user',
      blocks: [{ type: 'text', text }],
      timestamp,
      source: 'transcript'
    }
  }

  if (type === 'assistant.message') {
    const blocks: NativeChatBlock[] = []
    const text = nonBlankText(data.content)
    if (text) {
      blocks.push({ type: 'text', text })
    }
    blocks.push(...copilotToolRequestBlocks(data.toolRequests))
    if (blocks.length === 0) {
      return null
    }
    const model = extractString(data.model)
    return {
      id,
      role: 'assistant',
      blocks,
      timestamp,
      source: 'transcript',
      ...(model ? { model } : {})
    }
  }

  if (type === 'tool.execution_complete') {
    const callId = extractString(data.toolCallId)
    const resultRecord = asRecord(data.result)
    const errorRecord = asRecord(data.error)
    const rawOutput =
      resultRecord?.content ?? data.result ?? extractString(errorRecord?.message) ?? data.error
    const output = toolResultOutput(rawOutput)
    const isError = data.success === false
    if (!output && !isError) {
      return null
    }
    return {
      id,
      role: 'tool',
      blocks: [
        {
          type: 'tool-result',
          output,
          ...(callId ? { callId } : {}),
          ...(isError ? { isError: true } : {})
        }
      ],
      timestamp,
      source: 'transcript'
    }
  }

  return null
}

function copilotToolRequestBlocks(value: unknown): NativeChatBlock[] {
  if (!Array.isArray(value)) {
    return []
  }
  const blocks: NativeChatBlock[] = []
  for (const item of value) {
    const req = asRecord(item)
    if (!req) {
      continue
    }
    const name = extractString(req.name) ?? 'tool'
    const callId = extractString(req.toolCallId)
    let input: unknown = req.arguments
    if (typeof input === 'string') {
      try {
        input = JSON.parse(input)
      } catch {
        // Preserve non-JSON string arguments verbatim.
      }
    }
    blocks.push({
      type: 'tool-call',
      name,
      input: input ?? {},
      ...(callId ? { callId } : {})
    })
  }
  return blocks
}

function parseTimestamp(value: unknown): number | null {
  const parsed = timestampMs(value)
  return Number.isFinite(parsed) ? parsed : null
}
