import { describe, expect, it } from 'vitest'
import { parseClaudeCodeOtel, summarizeCosts } from './otel-parser'

const s = (key: string, stringValue: string) => ({ key, value: { stringValue } })
const doc = {
  resourceSpans: [
    {
      scopeSpans: [
        {
          spans: [
            {
              traceId: 't1',
              spanId: 'a',
              name: 'claude_code.interaction',
              startTimeUnixNano: '1000000000',
              endTimeUnixNano: '5000000000',
              attributes: [s('session.id', 'sess-1')]
            },
            {
              traceId: 't1',
              spanId: 'b',
              parentSpanId: 'a',
              name: 'claude_code.tool',
              startTimeUnixNano: '2000000000',
              endTimeUnixNano: '3000000000',
              status: { code: 2 }
            }
          ]
        }
      ]
    }
  ],
  resourceLogs: [
    {
      scopeLogs: [
        {
          logRecords: [
            {
              timeUnixNano: '1700000000000000000',
              attributes: [
                s('event.name', 'api_request'),
                s('session.id', 'sess-1'),
                s('model', 'm1'),
                { key: 'cost_usd', value: { doubleValue: 0.25 } },
                { key: 'input_tokens', value: { intValue: '100' } }
              ]
            },
            { attributes: [s('event.name', 'user_prompt')] }
          ]
        }
      ]
    }
  ]
}

describe('parseClaudeCodeOtel', () => {
  it('groups spans into traces and keeps only api_request cost events', () => {
    const { traces, costEvents } = parseClaudeCodeOtel(JSON.stringify(doc))
    expect(traces).toHaveLength(1)
    expect(traces[0]).toMatchObject({
      sessionId: 'sess-1',
      rootName: 'claude_code.interaction',
      durationMs: 4000,
      status: 'error',
      toolCalls: 1
    })
    expect(costEvents).toHaveLength(1)
    expect(summarizeCosts(costEvents)).toMatchObject({ totalUsd: 0.25, inputTokens: 100 })
  })

  it('returns empty results for malformed input', () => {
    expect(parseClaudeCodeOtel('{nope')).toEqual({ traces: [], costEvents: [] })
  })
})
