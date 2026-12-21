import type { InsightsTrace } from './otel-parser'

export type TicketHistoryEvent = {
  ticketId: string
  type: string
  data: Record<string, unknown>
  createdAt: string
}

export type FailureSignal = {
  source: 'ticket' | 'trace'
  ticketId: string | null
  traceId: string | null
  reason: string
  atMs: number
}

export type FailureGroup = {
  key: string
  label: string
  count: number
  ticketIds: string[]
  traceIds: string[]
  sources: { ticket: number; trace: number }
  lastSeenMs: number
}

const FAILURE_EVENT_TYPES = new Set(['blocked', 'failed', 'escalated', 'rejected', 'stopped'])
const REASON_FIELDS = ['reason', 'error', 'message'] as const
const MAX_KEY_LENGTH = 120

function firstString(data: Record<string, unknown>): string | null {
  for (const field of REASON_FIELDS) {
    const value = data[field]
    if (typeof value === 'string' && value.trim()) {
      return value
    }
  }
  return null
}

export function normalizeFailureReason(reason: string): string {
  return reason
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>')
    .replace(/\/[\w./-]+/g, '<path>')
    .replace(/\d+(\.\d+)?/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_KEY_LENGTH)
}

export function failureSignalsFromTicketEvents(events: TicketHistoryEvent[]): FailureSignal[] {
  const signals: FailureSignal[] = []
  for (const event of events) {
    if (!FAILURE_EVENT_TYPES.has(event.type)) {
      continue
    }
    const atMs = Date.parse(event.createdAt)
    signals.push({
      source: 'ticket',
      ticketId: event.ticketId,
      traceId: null,
      reason: firstString(event.data) ?? event.type,
      atMs: Number.isFinite(atMs) ? atMs : 0
    })
  }
  return signals
}

export function failureSignalsFromTraces(traces: InsightsTrace[]): FailureSignal[] {
  const signals: FailureSignal[] = []
  for (const trace of traces) {
    for (const span of trace.spans) {
      if (span.status !== 'error') {
        continue
      }
      const message = span.attributes['exception.message'] ?? span.attributes['error.message']
      const ticket = span.attributes['ticket.id']
      signals.push({
        source: 'trace',
        ticketId: typeof ticket === 'string' && ticket ? ticket : null,
        traceId: trace.traceId,
        reason: typeof message === 'string' && message ? message : `${span.name} failed`,
        atMs: span.startMs
      })
    }
  }
  return signals
}

export function groupFailures(signals: FailureSignal[]): FailureGroup[] {
  const groups = new Map<string, FailureGroup>()
  for (const signal of signals) {
    const key = normalizeFailureReason(signal.reason)
    const group = groups.get(key) ?? {
      key,
      label: signal.reason,
      count: 0,
      ticketIds: [],
      traceIds: [],
      sources: { ticket: 0, trace: 0 },
      lastSeenMs: 0
    }
    group.count += 1
    group.sources[signal.source] += 1
    group.lastSeenMs = Math.max(group.lastSeenMs, signal.atMs)
    if (signal.ticketId && !group.ticketIds.includes(signal.ticketId)) {
      group.ticketIds.push(signal.ticketId)
    }
    if (signal.traceId && !group.traceIds.includes(signal.traceId)) {
      group.traceIds.push(signal.traceId)
    }
    groups.set(key, group)
  }
  return [...groups.values()].sort(
    (a, b) => b.count - a.count || b.lastSeenMs - a.lastSeenMs || a.key.localeCompare(b.key)
  )
}
