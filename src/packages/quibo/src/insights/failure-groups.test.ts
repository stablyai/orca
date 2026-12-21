import { describe, expect, it } from 'vitest'
import {
  failureSignalsFromTicketEvents,
  failureSignalsFromTraces,
  groupFailures,
  normalizeFailureReason
} from './failure-groups'
import type { InsightsTrace } from './otel-parser'

describe('normalizeFailureReason', () => {
  it('collapses ids, paths, numbers and case into one key', () => {
    const a = normalizeFailureReason('Timed out after 30s waiting for /tmp/run/a.log')
    const b = normalizeFailureReason('timed out after 45s waiting for /var/x/b.log')
    expect(a).toBe('timed out after <n>s waiting for <path>')
    expect(b).toBe(a)
  })

  it('replaces uuids with a placeholder', () => {
    expect(normalizeFailureReason('ticket 1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed blocked')).toBe(
      'ticket <id> blocked'
    )
  })
})

describe('failureSignalsFromTicketEvents', () => {
  it('keeps only failure-like events and reads the reason field', () => {
    const signals = failureSignalsFromTicketEvents([
      {
        ticketId: 'Q-1',
        type: 'blocked',
        data: { reason: 'missing API token' },
        createdAt: '2026-01-01T00:00:00.000Z'
      },
      {
        ticketId: 'Q-1',
        type: 'comment',
        data: { body: 'hi' },
        createdAt: '2026-01-01T00:00:01.000Z'
      },
      { ticketId: 'Q-2', type: 'failed', data: {}, createdAt: '2026-01-01T00:00:02.000Z' }
    ])
    expect(signals.map((s) => [s.ticketId, s.reason])).toEqual([
      ['Q-1', 'missing API token'],
      ['Q-2', 'failed']
    ])
  })
})

describe('failureSignalsFromTraces', () => {
  it('turns only error spans into signals and keeps the trace id', () => {
    const trace: InsightsTrace = {
      traceId: 'trace-9',
      sessionId: null,
      rootName: 'root',
      startMs: 0,
      durationMs: 10,
      status: 'error',
      spanCount: 2,
      toolCalls: 1,
      llmCalls: 0,
      spans: [
        {
          traceId: 'trace-9',
          spanId: 's1',
          parentSpanId: null,
          name: 'claude_code.interaction',
          startMs: 0,
          durationMs: 10,
          status: 'ok',
          attributes: {}
        },
        {
          traceId: 'trace-9',
          spanId: 's2',
          parentSpanId: 's1',
          name: 'claude_code.tool.Bash',
          startMs: 2,
          durationMs: 5,
          status: 'error',
          attributes: { 'exception.message': 'exit code 1' }
        }
      ]
    }
    expect(failureSignalsFromTraces([trace])).toEqual([
      {
        source: 'trace',
        ticketId: null,
        traceId: 'trace-9',
        reason: 'exit code 1',
        atMs: 2
      }
    ])
  })
})

describe('groupFailures', () => {
  it('counts each reason once per group and orders by frequency', () => {
    const groups = groupFailures([
      { source: 'ticket', ticketId: 'Q-1', traceId: null, reason: 'Missing token 1', atMs: 1 },
      { source: 'ticket', ticketId: 'Q-2', traceId: null, reason: 'missing token 2', atMs: 5 },
      { source: 'trace', ticketId: 'Q-1', traceId: 't-1', reason: 'merge conflict', atMs: 9 },
      { source: 'ticket', ticketId: 'Q-1', traceId: null, reason: 'Missing token 3', atMs: 3 }
    ])
    expect(groups).toHaveLength(2)
    expect(groups[0]).toMatchObject({
      key: 'missing token <n>',
      count: 3,
      ticketIds: ['Q-1', 'Q-2'],
      traceIds: [],
      sources: { ticket: 3, trace: 0 },
      lastSeenMs: 5
    })
    expect(groups[1]).toMatchObject({ key: 'merge conflict', count: 1, traceIds: ['t-1'] })
  })
})
