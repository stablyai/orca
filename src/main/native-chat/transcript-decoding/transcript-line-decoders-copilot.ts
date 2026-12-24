import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../../shared/native-chat/native-chat-types'
import { extractString } from '../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import {
  isCopilotAgentPrompt,
  isCopilotSubagentRecord
} from '../../ai-vault/parsing/copilot-subagent-records'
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
  return record ? decodeCopilotRecord(record, fallbackId) : null
}

/**
 * Per-read decoder: a task_complete summary repeating the turn's last assistant text must surface
 * once, as the assistant row, in either scan direction. Forward scans emit the assistant and drop
 * the completion; reverse scans hold the completion until the nearest assistant decides it, then
 * emit the assistant and drop the held completion (or release it when the assistant differs).
 * An empty line flushes held messages at scan end.
 */
export function createCopilotTranscriptDecoder(scanDirection: 'forward' | 'reverse' = 'forward'): ((
  line: string,
  fallbackId: string
) => NativeChatMessage | null) & {
  primeFromSnapshot: (messages: readonly NativeChatMessage[]) => void
  resetState: () => void
} {
  let assistantText: string | null = null
  let taskCompleteText: string | null = null
  let pendingComplete: {
    text: string
    message: NativeChatMessage
    queueIndex: number
  } | null = null
  const queued: NativeChatMessage[] = []
  const releasePending = (): void => {
    if (pendingComplete) {
      // Why: the held completion precedes rows scanned after it, so it rejoins at its hold position.
      queued.splice(Math.min(pendingComplete.queueIndex, queued.length), 0, pendingComplete.message)
      pendingComplete = null
    }
  }
  const decode = (line: string, fallbackId: string): NativeChatMessage | null => {
    if (line === '') {
      releasePending()
      return queued.shift() ?? null
    }
    const record = parseJsonObject(line)
    if (!record) {
      return pendingComplete ? null : (queued.shift() ?? null)
    }
    const type = extractString(record.type)
    const data = asRecord(record.data)
    let produced: NativeChatMessage | null = null
    let suppress = false
    if (type && data && !isCopilotSubagentRecord(record, data)) {
      if (type === 'user.message') {
        assistantText = null
        taskCompleteText = null
        releasePending()
      } else if (type === 'assistant.message') {
        const text = nonBlankText(data.content)?.trim()
        if (scanDirection === 'reverse' && pendingComplete) {
          if (text && text === pendingComplete.text) {
            pendingComplete = null
            suppress = false
          } else {
            releasePending()
            suppress = false
          }
        } else if (text && text === taskCompleteText) {
          taskCompleteText = null
          suppress = true
        }
        // Why: only the nearest assistant may be suppressed by a completion; earlier ones stand.
        if (!suppress) {
          taskCompleteText = null
          assistantText = text ?? null
        }
      } else if (type === 'session.task_complete') {
        const text = summaryText(data.summary)?.trim()
        if (scanDirection === 'reverse') {
          if (text) {
            const message = decodeCopilotRecord(record, fallbackId)
            if (message) {
              releasePending()
              pendingComplete = { text, message, queueIndex: queued.length }
              suppress = true
            }
          }
        } else if (text && text === assistantText) {
          taskCompleteText = text
          suppress = true
        } else if (text) {
          taskCompleteText = text
        }
      }
    }
    if (!suppress) {
      produced = decodeCopilotRecord(record, fallbackId)
    }
    if (produced) {
      queued.push(produced)
    }
    // Why: rows scanned while a completion is held must not overtake it in emission order.
    return pendingComplete ? null : (queued.shift() ?? null)
  }
  return Object.assign(decode, {
    resetState: (): void => {
      assistantText = null
      taskCompleteText = null
      pendingComplete = null
      queued.length = 0
    },
    primeFromSnapshot: (messages: readonly NativeChatMessage[]): void => {
      // Why: only an assistant in the latest (still-open) turn may suppress a later completion.
      let text: string | null = null
      for (const message of messages.toReversed()) {
        if (message.role === 'user') {
          break
        }
        if (message.role === 'assistant') {
          text =
            message.blocks
              .filter((block) => block.type === 'text')
              .map((block) => block.text)
              .join('\n')
              .trim() || null
          break
        }
      }
      assistantText = text
      taskCompleteText = null
    }
  })
}

function decodeCopilotRecord(
  record: Record<string, unknown>,
  fallbackId: string
): NativeChatMessage | null {
  const type = extractString(record.type)
  const data = asRecord(record.data)
  if (!type || !data) {
    return null
  }
  if (isCopilotSubagentRecord(record, data)) {
    return null
  }
  const timestamp = parseTimestamp(record.timestamp)
  const recordId = extractString(record.id)
  const id = recordId ? `${fallbackId}:${recordId}` : fallbackId

  if (type === 'user.message') {
    // Synthetic context turns (`memory`, `autopilot`) have empty content and drop below.
    if (isCopilotAgentPrompt(extractString(data.source))) {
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

  // Autopilot stores the turn's answer only in the completion summary.
  if (type === 'session.task_complete') {
    const text = summaryText(data.summary)
    if (!text) {
      return null
    }
    return {
      id,
      role: 'assistant',
      blocks: [{ type: 'text', text }],
      timestamp,
      source: 'transcript',
      taskCompleteSummary: true
    }
  }

  return null
}

function summaryText(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const part of value) {
      const text = nonBlankText(asRecord(part)?.text)
      if (text) {
        return text
      }
    }
    return null
  }
  return nonBlankText(value)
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
