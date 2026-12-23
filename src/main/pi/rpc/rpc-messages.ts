import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  boundToolInput,
  JOURNAL_RUNNING_PREVIEW_LIMITS
} from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import {
  codemodeContentText,
  isNativeChatCodemodeToolName,
  type NativeChatCodemodeMetadata
} from '../../../shared/native-chat/tools/native-chat-codemode'
import { PiRpcCodemode, piRpcOutputPayload } from './rpc-codemode'
import { piRpcFileChange } from './rpc-file-change'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { displayedCustomMessageBlocks } from '../../native-chat/transcript-decoding/transcript-line-decoders-omp'
import {
  piRpcMessageEventSchema,
  piRpcToolEventSchema,
  type PiRpcMessage,
  type PiRpcMessageEvent
} from './rpc-protocol'
import type { PiRpcContextUsage } from './rpc-context-usage'

const resultSchema = lazyZodSchema(() =>
  z.object({
    content: z.array(z.object({ type: z.string(), text: z.string().optional() }))
  })
)
/** One row per turn: a second close of the same item is dropped. */
export function piRpcSkippedEventNotice(turn: string): ProviderTimelineEvent {
  return {
    type: 'item.close',
    item: `oversized:${turn}`,
    body: {
      kind: 'status',
      tone: 'warning',
      text: 'Pi sent an update too large to show, so part of this turn is missing here.'
    }
  }
}

const PI_TEXT_CHANNELS: Partial<Record<string, 'assistant' | 'reasoning'>> = {
  text_delta: 'assistant',
  text_end: 'assistant',
  thinking_delta: 'reasoning',
  thinking_end: 'reasoning'
}

/** Pi stamps assistant messages with `timestamp`; generation:ordinal is the fallback when absent. */
export class PiRpcMessages {
  private ordinal = 0
  private active?: number
  private activeStamp?: string
  private readonly seenTimestamps = new Map<number, number>()
  /** Extension messages stamp and number apart so one never shifts an assistant message's ID. */
  private readonly seenCustomTimestamps = new Map<number, number>()
  private customOrdinal = 0
  private readonly text = new Set<string>()
  /** Highest block index streamed in this message; Pi already closed those not still open. */
  private streamed = -1
  private readonly tools = new Map<string, AgentJournalToolCallItem>()
  // Closing events take these latest full fields; running journal rows retain only previews.
  private readonly whole = new Map<string, { input?: unknown; output?: string }>()
  private readonly codemode = new PiRpcCodemode()

  constructor(
    private readonly generation: string,
    private readonly context: PiRpcContextUsage
  ) {}

  reset(): void {
    this.active = undefined
    this.activeStamp = undefined
    this.seenTimestamps.clear()
    this.seenCustomTimestamps.clear()
    this.text.clear()
    this.streamed = -1
    this.tools.clear()
    this.whole.clear()
    this.codemode.clear()
  }

  /** A message_* frame, parsed once: Pi's message and the rows it maps to. */
  message(value: unknown, at: number): { message?: PiRpcMessage; events: ProviderTimelineEvent[] } {
    const parsed = piRpcMessageEventSchema.safeParse(value)
    if (!parsed.success) {
      throw new Error('Invalid Pi message event')
    }
    return { message: parsed.data.message, events: this.rows(parsed.data, at) }
  }

  private rows(event: PiRpcMessageEvent, at: number): ProviderTimelineEvent[] {
    const message = event.message ?? event.assistantMessageEvent?.partial
    const timestamp =
      typeof message?.timestamp === 'number' && Number.isFinite(message.timestamp)
        ? message.timestamp
        : undefined
    if (message?.role === 'custom') {
      // An extension message (pi.sendMessage) is its own closed row, never part of an assistant message.
      const blocks = event.type === 'message_end' ? displayedCustomMessageBlocks(message) : []
      return blocks.length === 0
        ? []
        : [
            {
              type: 'item.close',
              item: `custom:${this.stamp(timestamp, this.seenCustomTimestamps) ?? `${this.generation}:${++this.customOrdinal}`}`,
              body: { kind: 'message', role: 'system', blocks }
            }
          ]
    }
    if (message && message.role !== 'assistant') {
      return []
    }
    if (event.type === 'message_start') {
      this.active = ++this.ordinal
      this.activeStamp = this.stamp(timestamp)
      this.text.clear()
      this.streamed = -1
      return []
    }
    const events = this.context.live(event.usage ?? message?.usage, at)
    this.active ??= ++this.ordinal
    if (this.streamed === -1 && this.activeStamp === undefined) {
      this.activeStamp = this.stamp(timestamp)
    }
    const update = event.assistantMessageEvent
    const channel = update && PI_TEXT_CHANNELS[update.type]
    if (event.type === 'message_update' && update && channel) {
      const index = update.contentIndex ?? 0
      const item = this.key(index, channel)
      this.streamed = Math.max(this.streamed, index)
      if (update.type.endsWith('_end')) {
        // Pi ends each block before its message ends, so only concurrent blocks stay open.
        events.push(
          ...this.close(
            item,
            channel,
            typeof update.content === 'string' ? update.content : undefined
          )
        )
      } else if (update.delta !== undefined) {
        this.text.add(item)
        events.push({ type: 'text.delta', item: { id: item }, channel, text: update.delta })
      }
    }
    if (event.type === 'message_end' && message) {
      const content =
        typeof message.content === 'string'
          ? [{ type: 'text', text: message.content }]
          : message.content
      content.forEach((block, index) => {
        const channel =
          block.type === 'text' ? 'assistant' : block.type === 'thinking' ? 'reasoning' : undefined
        if (!channel) {
          return
        }
        const item = this.key(index, channel)
        if (index <= this.streamed && !this.text.has(item)) {
          return
        }
        const text = channel === 'assistant' ? block.text : block.thinking
        if (text !== undefined) {
          events.push(...this.close(item, channel, text))
        }
      })
      for (const item of this.text) {
        events.push({ type: 'text.close', item: { id: item } })
      }
      this.text.clear()
      this.streamed = -1
      this.active = undefined
      this.activeStamp = undefined
    }
    return events
  }

  tool(value: unknown): ProviderTimelineEvent[] {
    const parsed = piRpcToolEventSchema.safeParse(value)
    if (!parsed.success) {
      throw new Error('Invalid Pi tool event')
    }
    const event = parsed.data
    if (this.codemode.nestedEvent(event)) {
      return []
    }
    if (event.type === 'tool_execution_start') {
      this.codemode.startTopLevel(event.toolCallId)
    }
    const previous = this.tools.get(event.toolCallId)
    const held = this.whole.get(event.toolCallId)
    const result = event.result ?? event.partialResult
    const content = resultSchema.safeParse(result)
    const codemode = isNativeChatCodemodeToolName(event.toolName)
    const durationMs =
      typeof event.durationMs === 'number' &&
      event.durationMs >= 0 &&
      Number.isFinite(event.durationMs)
        ? event.durationMs
        : undefined
    const state =
      event.type === 'tool_execution_end' ? (event.isError ? 'failed' : 'completed') : 'running'
    const input = event.args === undefined ? held?.input : event.args
    const outcome = codemode
      ? this.codemode.outcome(event, result, state, held?.output, previous?.codemode, durationMs)
      : null
    const outputText = outcome
      ? outcome.outputText
      : result === undefined
        ? held?.output
        : content.success
          ? codemodeContentText(content.data.content).text
          : JSON.stringify(result)
    const outputPayload = piRpcOutputPayload({
      outputText,
      previous,
      running: state === 'running',
      resultUndefined: result === undefined,
      codemode
    })
    const metadata: NativeChatCodemodeMetadata | undefined = outcome?.metadata
    const body: AgentJournalToolCallItem = {
      kind: 'tool-call',
      name: event.toolName,
      callId: event.toolCallId,
      input:
        input === undefined
          ? (previous?.input ?? null)
          : state === 'running'
            ? event.args === undefined && previous
              ? previous.input
              : boundToolInput(input, JOURNAL_RUNNING_PREVIEW_LIMITS)
            : input,
      state,
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(metadata === undefined ? {} : { codemode: metadata }),
      ...(outputPayload === undefined ? {} : { output: outputPayload })
    }
    if (state === 'running') {
      this.tools.set(event.toolCallId, body)
      this.whole.set(event.toolCallId, { input, output: outputText })
    } else {
      this.tools.delete(event.toolCallId)
      this.whole.delete(event.toolCallId)
    }
    return [
      {
        type: state === 'running' ? (previous ? 'item.update' : 'item.open') : 'item.close',
        item: `tool:${event.toolCallId}`,
        body: (state === 'completed' && piRpcFileChange(event.toolName, input, result)) || body
      }
    ]
  }

  private close(
    item: string,
    channel: 'assistant' | 'reasoning',
    text: string | undefined
  ): ProviderTimelineEvent[] {
    const events: ProviderTimelineEvent[] = []
    // A snapshot without deltas still opens the same message row.
    if (!this.text.has(item) && text) {
      events.push({ type: 'text.delta', item: { id: item }, channel, text })
    }
    events.push({ type: 'text.close', item: { id: item }, text })
    this.text.delete(item)
    return events
  }

  /** A replay-stable message ID from Pi's timestamp, or undefined to fall back to generation:ordinal. */
  private stamp(
    timestamp: number | undefined,
    seenTimestamps = this.seenTimestamps
  ): string | undefined {
    if (timestamp === undefined) {
      return undefined
    }
    const seen = seenTimestamps.get(timestamp)
    if (seen === undefined && seenTimestamps.size >= 256) {
      // Never evict a previously seen timestamp; fall back to generation:ordinal past 256 distinct stamps.
      return undefined
    }
    const count = seen ?? 0
    seenTimestamps.set(timestamp, count + 1)
    return count === 0 ? `ts:${timestamp}` : `ts:${timestamp}:${count}`
  }

  private key(index: number, channel: string): string {
    return `message:${this.activeStamp ?? `${this.generation}:${this.active}`}:${index}:${channel}`
  }
}
