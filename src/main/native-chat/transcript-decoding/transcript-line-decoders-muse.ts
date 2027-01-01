// Muse session.jsonl (<root>/YYYY/MM/DD/<uuid>/session.jsonl) holds a few conversation records
// among heavy runtime bookkeeping; everything but user intents and run message/tool/terminal
// events skips. Question prompts skip too: their request_user_input call and result already render.

import {
  NATIVE_CHAT_INTERRUPTED_STATUS_TEXT,
  type NativeChatBlock,
  type NativeChatMessage
} from '#shared/native-chat/native-chat-types'
import { museOrderingMs } from '../../ai-vault/scanners/muse/muse-ordering-ms'
import {
  createMuseUserTurnTracker,
  extractMuseRefillTexts
} from '../../ai-vault/scanners/muse/muse-user-turn-tracker'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { arrayValue, asRecord } from '../../ai-vault/parsing/session-record-fields'
import type { NativeChatDecodedLine } from './transcript-decoded-line'
import { extractString } from '#shared/text/trimmed-string'

export function decodeMuseTranscriptLine(line: string, fallbackId: string): NativeChatDecodedLine {
  const outer = parseJsonObject(line)
  if (outer && !asRecord(outer.payload) && Array.isArray(outer.children)) {
    return decodeFrameChildren(outer.children, fallbackId)
  }
  return decodeRecord(outer, fallbackId)
}

/** Stateful per-import decoder that recovers skill turns lacking `runtime.user_intent.accepted`. */
export function createMuseTranscriptImportDecoder<Identity>(
  maxPendingBytes: number,
  onMessage: (message: NativeChatMessage, identity: Identity) => void
) {
  type Meta = { id: string; timestamp: number | null; identity: Identity }
  const tracker = createMuseUserTurnTracker<Meta>(maxPendingBytes, (text, meta) => {
    const blocks: NativeChatBlock[] = [{ type: 'text', text }]
    onMessage(
      { id: meta.id, role: 'user', blocks, timestamp: meta.timestamp, source: 'transcript' },
      meta.identity
    )
  })
  return {
    decodeLine(
      line: string,
      fallbackId: string,
      resolveId: (id: string, slot: number) => Identity
    ): void {
      const outer = parseJsonObject(line)
      let slot = 0
      const visit = (record: Record<string, unknown> | null, recordFallbackId: string) => {
        const payload = asRecord(record?.payload)
        if (!record || !payload) {
          return
        }
        const message = decodeRecord(record, recordFallbackId)
        if (record.payload_type === 'runtime.user_intent.accepted' && message) {
          tracker.acceptIntent(extractString(payload.intent_id))
        } else if (payload.kind === 'run') {
          const event = asRecord(payload.event)
          const id = extractString(record.id) ?? recordFallbackId
          const meta = () => ({
            id,
            timestamp: museOrderingMs(record.recorded_at),
            identity: resolveId(id, slot++)
          })
          tracker.observeRunEvent(event?.kind, extractString(payload.run_id), event?.prompt, meta)
        }
        if (message) {
          onMessage(message, resolveId(message.id, slot++))
        }
      }
      if (outer && !asRecord(outer.payload) && Array.isArray(outer.children)) {
        outer.children.forEach((child, index) => {
          const raw = asRecord(child)?.record_json
          visit(typeof raw === 'string' ? parseJsonObject(raw) : null, `${fallbackId}:${index}`)
        })
      } else {
        visit(outer, fallbackId)
      }
    },
    flush: () => tracker.flushAll(),
    pendingBytes: () => tracker.pendingBytes()
  }
}

// Frames never nest, so a child is decoded as a plain record.
function decodeSingleMuseRecord(line: string, fallbackId: string): NativeChatMessage | null {
  return decodeRecord(parseJsonObject(line), fallbackId)
}

function decodeRecord(
  record: Record<string, unknown> | null,
  fallbackId: string
): NativeChatMessage | null {
  const payload = asRecord(record?.payload)
  if (!record || !payload) {
    return null
  }
  const id = extractString(record.id) ?? fallbackId
  const timestamp = museOrderingMs(record.recorded_at)
  const message = (role: NativeChatMessage['role'], blocks: NativeChatBlock[]) =>
    blocks.length === 0 ? null : { id, role, blocks, timestamp, source: 'transcript' as const }

  if (record.payload_type === 'runtime.user_intent.accepted') {
    return message('user', textBlocks(payload.refill_blocks))
  }
  // Task-stream events (`payload.kind: 'task'`) are scheduler bookkeeping, not conversation.
  const event = payload.kind === 'run' ? asRecord(payload.event) : null
  switch (event?.kind) {
    case 'assistant_message_committed': {
      const text = typeof event.text === 'string' && event.text.trim() ? event.text : null
      return message('assistant', text ? [{ type: 'text', text }] : [])
    }
    case 'assistant_tool_calls_committed':
      return message('assistant', arrayValue(event.tool_calls).flatMap(toolCallBlock))
    case 'tool_result_batch_committed':
      return message('tool', arrayValue(event.results).flatMap(toolResultBlock))
    case 'terminal':
      return message('system', runEndBlocks(event))
    default:
      return null
  }
}

// A retained frame batches records; each decodable child stays its own message with its own role.
function decodeFrameChildren(children: unknown[], fallbackId: string): NativeChatDecodedLine {
  const decoded = children.flatMap((child, index) => {
    const raw = asRecord(child)?.record_json
    const message =
      typeof raw === 'string' ? decodeSingleMuseRecord(raw, `${fallbackId}:${index}`) : null
    return message ? [message] : []
  })
  return decoded.length <= 1 ? (decoded[0] ?? null) : decoded
}

function runEndBlocks(event: Record<string, unknown>): NativeChatBlock[] {
  if (event.terminal === 'cancelled') {
    return [{ type: 'text', text: NATIVE_CHAT_INTERRUPTED_STATUS_TEXT }]
  }
  // The log records API errors, such as an exhausted usage limit, only as the run's failure reason.
  const reason = event.terminal === 'failed' ? extractString(event.reason) : null
  // Without the error tone, the settled turn folds the reason out of sight.
  return reason ? [{ type: 'text', text: reason, tone: 'error' }] : []
}

function textBlocks(value: unknown): NativeChatBlock[] {
  return extractMuseRefillTexts(value).map((text) => ({ type: 'text', text }))
}

function toolCallBlock(value: unknown): NativeChatBlock[] {
  const call = asRecord(value)
  if (!call) {
    return []
  }
  const callId = extractString(call.call_id)
  return [
    {
      type: 'tool-call',
      name: extractString(call.name) ?? 'tool',
      input: parseJsonText(call.args) ?? call.args ?? '',
      ...(callId ? { callId } : {})
    }
  ]
}

function toolResultBlock(value: unknown): NativeChatBlock[] {
  const result = asRecord(value)
  if (!result) {
    return []
  }
  const callId = extractString(result.tool_call_id)
  const text = typeof result.text === 'string' ? result.text : ''
  // bash/bash_input results are JSON envelopes; show their captured output, not the envelope.
  const shell = asRecord(parseJsonText(text))
  // A command moved to the background reports `execution_state` in place of `terminal_status`.
  const shellOutput =
    typeof shell?.output === 'string' &&
    (typeof shell.terminal_status === 'string' || typeof shell.execution_state === 'string')
      ? shell.output
      : null
  // Calls that never ran carry only this text prefix; the log has no error field.
  const isError =
    shellOutput === null
      ? /^tool (?:failed: |denied: |unavailable: |cancelled$)/.test(text)
      : typeof shell?.terminal_status === 'string' && shell.terminal_status !== 'completed'
  return [
    {
      type: 'tool-result',
      output: shellOutput ?? text,
      ...(isError ? { isError: true } : {}),
      ...(callId ? { callId } : {})
    }
  ]
}

function parseJsonText(value: unknown): unknown {
  if (typeof value !== 'string') {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed
  } catch {
    return undefined
  }
}
