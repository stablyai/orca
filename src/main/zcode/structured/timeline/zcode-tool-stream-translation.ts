import { journalPayload } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import type { ZcodeSubagentTracker } from './zcode-subagents'
import {
  asJsonRecord as asRecord,
  readNonEmptyString as readString
} from '../../app-server/zcode-json-record'

function stringifyOutput(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined
  }
  if (typeof value === 'string') {
    return value
  }
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

/** Unwrap ZCode's `{ success, content, perf }` Agent tool envelope and drop async-launch receipts. */
function formatSubagentParentOutput(rawOutput: unknown, isError: boolean): string | undefined {
  if (isError) {
    return stringifyOutput(rawOutput)
  }
  let content: string | undefined
  const rec = asRecord(rawOutput)
  if (rec && typeof rec.content === 'string') {
    content = rec.content
  } else if (typeof rawOutput === 'string') {
    const trimmed = rawOutput.trim()
    if (trimmed.startsWith('{')) {
      try {
        const parsed = asRecord(JSON.parse(trimmed))
        if (parsed && typeof parsed.content === 'string') {
          content = parsed.content
        }
      } catch {
        // Leave non-JSON strings untouched below.
      }
    }
    content ??= rawOutput
  }
  if (content === undefined) {
    return stringifyOutput(rawOutput)
  }
  const trimmed = content.trim()
  if (
    !trimmed ||
    trimmed.startsWith('Async agent launched successfully.') ||
    trimmed.includes('(This tool result is internal metadata')
  ) {
    return undefined
  }
  return trimmed
}

export class ZcodeToolStreamTranslator {
  private readonly openTools = new Map<
    string,
    { name: string; input: unknown; inputBuffer: string }
  >()

  modelStreaming(
    payload: unknown,
    turnKey: string | null,
    providerSessionId: string
  ): ProviderTimelineEvent[] {
    const rec = asRecord(payload)
    if (!rec) {
      return []
    }
    const kind = readString(rec.kind)
    const join = { thread: providerSessionId, ...(turnKey ? { turn: turnKey } : {}) }
    const msgId = readString(rec.assistantMessageId) ?? readString(rec.partId)

    if (kind === 'text_delta') {
      const delta = typeof rec.delta === 'string' ? rec.delta : ''
      if (!delta) {
        return []
      }
      return [
        {
          type: 'text.delta',
          item: msgId ? { id: `text:${msgId}` } : { stream: 'assistant' },
          channel: 'assistant',
          text: delta,
          join
        }
      ]
    }

    if (kind === 'reasoning_delta') {
      const delta = typeof rec.delta === 'string' ? rec.delta : ''
      if (!delta) {
        return []
      }
      return [
        {
          type: 'text.delta',
          item: msgId ? { id: `reasoning:${msgId}` } : { stream: 'reasoning' },
          channel: 'reasoning',
          text: delta,
          join
        }
      ]
    }

    if (kind === 'tool_input_start') {
      const callId = readString(rec.toolCallId)
      const name = readString(rec.toolName) ?? 'tool'
      if (!callId) {
        return []
      }
      this.openTools.set(callId, { name, input: {}, inputBuffer: '' })
      return [
        {
          type: 'item.open',
          item: `tool:${callId}`,
          join,
          body: { kind: 'tool-call', name, input: {}, callId, state: 'running' }
        }
      ]
    }

    if (kind === 'tool_input_delta') {
      const callId = readString(rec.toolCallId)
      const delta = typeof rec.delta === 'string' ? rec.delta : ''
      if (!callId || !delta) {
        return []
      }
      const existing = this.openTools.get(callId)
      if (!existing) {
        return []
      }
      existing.inputBuffer += delta
      return []
    }

    if (kind === 'tool_input_end' || kind === 'tool_call') {
      const callId = readString(rec.toolCallId)
      if (!callId) {
        return []
      }
      const existing = this.openTools.get(callId)
      const name = readString(rec.toolName) ?? existing?.name ?? 'tool'
      let input = rec.input ?? existing?.input ?? {}
      if (rec.input === undefined && existing?.inputBuffer) {
        try {
          input = JSON.parse(existing.inputBuffer)
        } catch {
          input = { raw: existing.inputBuffer }
        }
      }
      this.openTools.set(callId, { name, input, inputBuffer: '' })
      return [
        {
          type: existing ? 'item.update' : 'item.open',
          item: `tool:${callId}`,
          join,
          body: { kind: 'tool-call', name, input, callId, state: 'running' }
        }
      ]
    }

    return []
  }

  toolUpdated(
    payload: unknown,
    turnKey: string | null,
    providerSessionId: string,
    subagents: ZcodeSubagentTracker,
    at: number
  ): { events: ProviderTimelineEvent[]; subagentToolSettled: boolean } {
    const rec = asRecord(payload)
    if (!rec) {
      return { events: [], subagentToolSettled: false }
    }
    const kind = readString(rec.kind)
    if (kind === 'batch') {
      return { events: [], subagentToolSettled: false }
    }
    const callId = readString(rec.toolCallId)
    if (!callId) {
      return { events: [], subagentToolSettled: false }
    }

    // Mirrored subagent tool calls carry source: "subagent" and must be attributed to that child.
    const producer = subagents.observeSubagentToolEvent(rec, at) ?? undefined
    const existing = this.openTools.get(callId)
    const name = readString(rec.toolName) ?? existing?.name ?? 'tool'
    const input = rec.input ?? existing?.input ?? {}
    const join = { thread: providerSessionId, ...(turnKey ? { turn: turnKey } : {}) }
    const itemKey = producer ? `subagent-tool:${producer.agentId}:${callId}` : `tool:${callId}`

    if (kind === 'scheduled' || kind === 'started' || kind === 'progress') {
      const alreadyOpen = this.openTools.has(callId)
      this.openTools.set(callId, { name, input, inputBuffer: '' })
      const output = stringifyOutput(rec.output ?? rec.progress)
      return {
        subagentToolSettled: false,
        events: [
          {
            type: alreadyOpen ? 'item.update' : 'item.open',
            item: itemKey,
            ...(producer ? { producer } : {}),
            join,
            body: {
              kind: 'tool-call',
              name,
              input,
              callId,
              state: 'running',
              ...(output !== undefined ? { output: journalPayload(output) } : {})
            }
          }
        ]
      }
    }

    if (kind === 'result' || kind === 'error') {
      this.openTools.delete(callId)
      const isError = kind === 'error' || rec.isError === true
      const rawOutput = isError
        ? (rec.error ?? rec.message ?? rec.output)
        : (rec.output ?? rec.result)
      const isSubagentParentTool =
        !producer && (name === 'Agent' || name === 'Task' || name === 'subagent')
      const output = isSubagentParentTool
        ? formatSubagentParentOutput(rawOutput, isError)
        : stringifyOutput(rawOutput)
      return {
        subagentToolSettled: isSubagentParentTool,
        events: [
          {
            type: 'item.close',
            item: itemKey,
            ...(producer ? { producer } : {}),
            join,
            body: {
              kind: 'tool-call',
              name,
              input,
              callId,
              state: isError ? 'failed' : 'completed',
              ...(output !== undefined ? { output: journalPayload(output) } : {})
            }
          }
        ]
      }
    }

    return { events: [], subagentToolSettled: false }
  }

  reset(): void {
    this.openTools.clear()
  }
}
