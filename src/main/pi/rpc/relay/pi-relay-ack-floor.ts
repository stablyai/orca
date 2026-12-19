import { leadingJsonEnvelope } from '../../../../shared/json-stream/json-rpc-record-prefix'
import type { ProviderRelayAckFloor } from '../../../provider-relay/relayed-provider-output'

const TYPE_PREFIX = '{"type":"'
const ENVELOPE_SCAN_CHARS = 4096
const MAX_OPEN_ITEMS = 256
const UNORDERED_NEEDLES = [
  '"message_start"',
  '"message_end"',
  '"tool_execution_start"',
  '"tool_execution_end"',
  '"agent_end"'
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readToolCallId(line: string): string | null {
  const { properties } = leadingJsonEnvelope(line.slice(0, ENVELOPE_SCAN_CHARS), {
    stopAtContainer: true,
    maxFields: 8
  })
  const id = properties.find((property) => property.key === 'toolCallId')?.value
  if (typeof id === 'string' && id.length > 0) {
    return id
  }
  try {
    const parsed: unknown = JSON.parse(line)
    return isRecord(parsed) && typeof parsed.toolCallId === 'string' && parsed.toolCallId.length > 0
      ? parsed.toolCallId
      : null
  } catch {
    return null
  }
}

function readFloorEvent(line: string): { type: string; toolCallId?: string } | null {
  if (line.startsWith(TYPE_PREFIX)) {
    const end = line.indexOf('"', TYPE_PREFIX.length)
    if (end === -1) {
      return null
    }
    const type = line.slice(TYPE_PREFIX.length, end)
    if (type === 'message_start' || type === 'message_end' || type === 'agent_end') {
      return { type }
    }
    if (type === 'tool_execution_start' || type === 'tool_execution_end') {
      const toolCallId = readToolCallId(line)
      return toolCallId ? { type, toolCallId } : null
    }
    return null
  }
  if (!UNORDERED_NEEDLES.some((needle) => line.includes(needle))) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(line)
    if (!isRecord(parsed) || typeof parsed.type !== 'string') {
      return null
    }
    const toolCallId =
      typeof parsed.toolCallId === 'string' && parsed.toolCallId.length > 0
        ? parsed.toolCallId
        : undefined
    return { type: parsed.type, ...(toolCallId ? { toolCallId } : {}) }
  } catch {
    return null
  }
}

/**
 * Holds Pi relay acks before the oldest open `message_start` or `tool_execution_start` until its
 * matching end (or `agent_end`) has been read, so a reattach replays the open message and tool
 * inputs whole without fragmenting rows or losing edit/write args.
 */
export function piRelayAckFloor(): ProviderRelayAckFloor & {
  floor: (through?: number) => number | null
} {
  let openMessage: number | null = null
  const tools = new Map<string, number>()
  /** Range of open tool starts evicted past `MAX_OPEN_ITEMS`, held until `agent_end` or `released`. */
  let overflowToolMin: number | null = null
  let overflowToolMax: number | null = null
  /** Ended items still held until the reader passes `stop`, because `observe` sees pushed lines ahead of it. */
  const closed: { start: number; maxStart: number; stop: number }[] = []

  const pushClosed = (start: number, stop: number, maxStart = start): void => {
    if (closed.length >= MAX_OPEN_ITEMS) {
      // Merge into the newest tail entry while retaining maxStart so released() never drops still-retained spans.
      const last = closed.at(-1)
      if (last) {
        last.start = Math.min(last.start, start)
        last.maxStart = Math.max(last.maxStart, maxStart)
        last.stop = Math.max(last.stop, stop)
        return
      }
    }
    closed.push({ start, maxStart, stop })
  }

  return {
    released: (seq) => {
      if (openMessage !== null && openMessage <= seq) {
        openMessage = null
      }
      if (overflowToolMin !== null && overflowToolMax !== null) {
        if (overflowToolMax <= seq) {
          overflowToolMin = null
          overflowToolMax = null
        } else if (overflowToolMin <= seq) {
          overflowToolMin = seq + 1
        }
      }
      for (const [id, start] of tools) {
        if (start <= seq) {
          tools.delete(id)
        }
      }
      let write = 0
      for (let read = 0; read < closed.length; read += 1) {
        const entry = closed[read]
        if (entry.maxStart > seq) {
          if (entry.start <= seq) {
            entry.start = seq + 1
          }
          closed[write++] = entry
        }
      }
      closed.length = write
    },
    observe: (seq, line) => {
      const event = readFloorEvent(line)
      if (!event) {
        return
      }
      if (event.type === 'message_start') {
        openMessage = seq
      } else if (event.type === 'message_end') {
        if (openMessage !== null) {
          pushClosed(openMessage, seq)
          openMessage = null
        }
      } else if (event.type === 'tool_execution_start' && event.toolCallId) {
        tools.delete(event.toolCallId)
        if (tools.size >= MAX_OPEN_ITEMS) {
          const oldest = tools.entries().next().value
          if (oldest !== undefined) {
            tools.delete(oldest[0])
            const evicted = oldest[1]
            overflowToolMin =
              overflowToolMin === null ? evicted : Math.min(overflowToolMin, evicted)
            overflowToolMax =
              overflowToolMax === null ? evicted : Math.max(overflowToolMax, evicted)
          }
        }
        tools.set(event.toolCallId, seq)
      } else if (event.type === 'tool_execution_end' && event.toolCallId) {
        const start = tools.get(event.toolCallId)
        if (start !== undefined) {
          tools.delete(event.toolCallId)
          pushClosed(start, seq)
        }
      } else if (event.type === 'agent_end') {
        if (openMessage !== null) {
          pushClosed(openMessage, seq)
          openMessage = null
        }
        if (overflowToolMin !== null && overflowToolMax !== null) {
          pushClosed(overflowToolMin, seq, overflowToolMax)
          overflowToolMin = null
          overflowToolMax = null
        }
        for (const start of tools.values()) {
          pushClosed(start, seq)
        }
        tools.clear()
      }
    },
    floor: (through?: number) => {
      if (through === undefined) {
        closed.length = 0
      } else {
        const due = closed.findIndex(({ stop }) => stop > through)
        if (due === -1) {
          closed.length = 0
        } else if (due > 0) {
          closed.splice(0, due)
        }
      }
      const cutoff = through ?? Number.POSITIVE_INFINITY
      let min = Number.POSITIVE_INFINITY
      if (openMessage !== null && openMessage <= cutoff) {
        min = Math.min(min, openMessage)
      }
      if (overflowToolMin !== null && overflowToolMin <= cutoff) {
        min = Math.min(min, overflowToolMin)
      }
      for (const start of tools.values()) {
        if (start <= cutoff && start < min) {
          min = start
        }
      }
      for (const entry of closed) {
        if (entry.start <= cutoff && entry.start < min) {
          min = entry.start
        }
      }
      return min === Number.POSITIVE_INFINITY ? null : min
    }
  }
}
