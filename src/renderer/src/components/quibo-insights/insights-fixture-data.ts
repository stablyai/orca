import { parseClaudeCodeOtel } from '../../../../packages/quibo/src/insights/otel-parser'
import type { TicketHistoryEvent } from '../../../../packages/quibo/src/insights/failure-groups'

const s = (key: string, stringValue: string) => ({ key, value: { stringValue } })
const BASE = 1_760_000_000_000
const DAY = 86_400_000
const ns = (ms: number): string => String(Math.round(ms) * 1_000_000)

type SpanSeed = [string, string | null, string, number, number, boolean?]

function trace(traceId: string, session: string, startOffsetMs: number, seeds: SpanSeed[]) {
  return seeds.map(([spanId, parent, name, off, dur, err]) => ({
    traceId,
    spanId,
    parentSpanId: parent ?? '',
    name,
    startTimeUnixNano: ns(BASE + startOffsetMs + off),
    endTimeUnixNano: ns(BASE + startOffsetMs + off + dur),
    attributes: [s('session.id', session)],
    status: { code: err ? 2 : 1 }
  }))
}

const costRows: [number, string, string, number, number, number][] = [
  [0, 'sess-fix-auth', 'claude-sonnet-5-5', 0.42, 18_200, 2_100],
  [3_600_000, 'sess-fix-auth', 'claude-sonnet-5-5', 0.77, 31_000, 4_800],
  [DAY, 'sess-pipeline-tab', 'claude-opus-5', 2.35, 52_000, 9_400],
  [DAY + 1_800_000, 'sess-pipeline-tab', 'claude-sonnet-5-5', 0.61, 24_500, 3_300],
  [DAY + 7_200_000, 'sess-notion-sync', 'claude-haiku-5', 0.08, 9_000, 1_200],
  [2 * DAY, 'sess-notion-sync', 'claude-sonnet-5-5', 0.93, 40_000, 6_100],
  [2 * DAY + 3_600_000, 'sess-pipeline-tab', 'claude-opus-5', 1.88, 47_000, 7_700]
]

export const FIXTURE_OTEL_EXPORT = {
  resourceSpans: [
    {
      scopeSpans: [
        {
          spans: [
            ...trace('trace-0001', 'sess-fix-auth', 0, [
              ['a1', null, 'claude_code.interaction', 0, 42_000],
              ['a2', 'a1', 'claude_code.llm_request', 200, 9_000],
              ['a3', 'a1', 'claude_code.tool.Read', 9_300, 800],
              ['a4', 'a1', 'claude_code.tool.Edit', 10_200, 1_400],
              ['a5', 'a1', 'claude_code.llm_request', 11_800, 14_000],
              ['a6', 'a1', 'claude_code.tool.Bash', 26_000, 15_000]
            ]),
            ...trace('trace-0002', 'sess-pipeline-tab', DAY, [
              ['b1', null, 'claude_code.interaction', 0, 96_000],
              ['b2', 'b1', 'claude_code.llm_request', 300, 22_000],
              ['b3', 'b1', 'claude_code.tool.Grep', 22_500, 1_100],
              ['b4', 'b1', 'claude_code.llm_request', 23_800, 31_000],
              ['b5', 'b1', 'claude_code.tool.Bash', 55_000, 38_000, true]
            ]),
            ...trace('trace-0003', 'sess-notion-sync', 2 * DAY, [
              ['c1', null, 'claude_code.interaction', 0, 18_500],
              ['c2', 'c1', 'claude_code.llm_request', 100, 6_000],
              ['c3', 'c1', 'claude_code.tool.Write', 6_300, 900]
            ])
          ]
        }
      ]
    }
  ],
  resourceLogs: [
    {
      scopeLogs: [
        {
          logRecords: costRows.map(([off, session, model, cost, input, output]) => ({
            timeUnixNano: ns(BASE + off),
            attributes: [
              s('event.name', 'api_request'),
              s('session.id', session),
              s('model', model),
              { key: 'cost_usd', value: { doubleValue: cost } },
              { key: 'input_tokens', value: { intValue: String(input) } },
              { key: 'output_tokens', value: { intValue: String(output) } }
            ]
          }))
        }
      ]
    }
  ]
}

export const FIXTURE_PARSED = parseClaudeCodeOtel(FIXTURE_OTEL_EXPORT)

const ticketEvent = (
  ticketId: string,
  type: string,
  data: Record<string, unknown>,
  offsetMs: number
): TicketHistoryEvent => ({
  ticketId,
  type,
  data,
  createdAt: new Date(BASE + offsetMs).toISOString()
})

export const FIXTURE_TICKET_EVENTS: TicketHistoryEvent[] = [
  ticketEvent('Q-101', 'blocked', { reason: 'Missing GitHub token for CI status' }, 0),
  ticketEvent('Q-104', 'blocked', { reason: 'Missing GitHub token for CI status' }, DAY),
  ticketEvent('Q-107', 'failed', { error: 'Merge conflict in src/main/index.ts' }, DAY + 3_600_000),
  ticketEvent('Q-109', 'escalated', { reason: 'Spec needs owner approval' }, 2 * DAY),
  ticketEvent('Q-110', 'comment', { body: 'looks good' }, 2 * DAY + 60_000)
]
