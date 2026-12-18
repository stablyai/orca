import { expect, it } from 'vitest'
import { readAgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { AcpAgentError } from '../transport/acp-errors'
import { OMP_ACP_DIALECT } from './omp-dialect'

const AT = Date.UTC(2026, 11, 12, 19, 1, 30)

function translateOmpTurn(options: {
  updates?: {
    method?: string
    params?: unknown
    sessionUpdate?: 'agent_message_chunk' | 'agent_thought_chunk'
    messageId?: string
    text?: string
  }[]
  error?: AcpAgentError
  at?: number
}) {
  const baseAt = options.at ?? AT
  const lane = new AcpTimelineTranslator({
    sessionId: 'omp-session',
    dialect: OMP_ACP_DIALECT,
    agentName: 'OMP'
  })
  lane.openPrompt('prompt-1', baseAt)
  const updates = options.updates ?? []
  const events = [
    ...updates.flatMap((entry, index) =>
      lane.notification(
        entry.method ?? 'session/update',
        entry.params ?? {
          sessionId: 'omp-session',
          update: {
            sessionUpdate: entry.sessionUpdate ?? 'agent_message_chunk',
            ...(entry.messageId === undefined ? {} : { messageId: entry.messageId }),
            content: { type: 'text', text: entry.text ?? '' }
          }
        },
        baseAt + index + 1
      )
    ),
    ...(options.error
      ? lane.promptFailed('prompt-1', options.error, baseAt + updates.length + 2)
      : lane.promptResult('prompt-1', { stopReason: 'end_turn' }, baseAt + updates.length + 2))
  ]
  const statusRows = events.flatMap((event) =>
    event.type === 'item.update' && event.body.kind === 'status' ? [event.body] : []
  )
  const textDeltas = events.flatMap((event) => (event.type === 'text.delta' ? [event.text] : []))
  const turnEnd = events.find((event) => event.type === 'turn.end')
  const lastRow = statusRows.at(-1)
  const fact = readAgentSessionFailureFact(lastRow?.failure)
  return {
    statusRows,
    fact,
    limit: fact?.kind === 'usageLimitReached' ? (fact.usageLimit ?? {}) : null,
    textDeltas,
    turnEnd
  }
}

const OMP_429_ERROR = new AcpAgentError(-32603, 'Internal error: Provider request failed', {
  provider: 'magpie',
  model: 'codex/gpt-6.3-astra',
  httpStatus: 429
})

it('classifies OMP usage-limit chunks + generic 429 RPC errors as usageLimitReached with retry-after-ms', () => {
  const result = translateOmpTurn({
    updates: [
      {
        messageId: 'msg-err-1',
        text: '429 ChatGPT: The usage limit has been reached (type=usage_limit_reached) retry-after-ms=6488000'
      }
    ],
    error: OMP_429_ERROR
  })
  expect(result.textDeltas).toEqual([])
  expect(result.limit).toEqual({ resetsAt: AT + 1 + 6_488_000 })
  expect(result.fact?.detail?.text).toBe(
    '429 ChatGPT: The usage limit has been reached (type=usage_limit_reached)'
  )
  expect(result.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'failure' })
})

it('falls back to relative wait phrases when retry-after-ms is absent', () => {
  const approxFallback = translateOmpTurn({
    updates: [
      {
        messageId: 'msg-err-3',
        text: 'ChatGPT rate limit exceeded. Try again in ~15 min.'
      }
    ],
    error: OMP_429_ERROR
  })
  expect(approxFallback.limit).toEqual({ resetsAt: AT + 1 + 15 * 60_000 })
})

it('leaves a bare 429 RPC error without provider words a plain failure', () => {
  const bare429 = translateOmpTurn({ error: OMP_429_ERROR })
  expect(bare429.limit).toBeNull()
  expect(bare429.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'failure' })
})

it('reads the reset from the provider message OMP 19.5.1+ appends to the 429 RPC error', () => {
  const result = translateOmpTurn({
    error: new AcpAgentError(
      -32603,
      'Internal error: Provider request failed: You have hit your ChatGPT usage limit (plus plan). Try again in ~158 min.',
      { provider: 'openai-codex', model: 'gpt-5.5', httpStatus: 429 }
    )
  })
  expect(result.limit).toEqual({ resetsAt: AT + 2 + 158 * 60_000 })
})

it('leaves an OMP harness error that names a disk quota a plain failure', () => {
  const result = translateOmpTurn({
    error: new AcpAgentError(
      -32603,
      "Internal error: Agent run failed: EDQUOT: disk quota exceeded, write '/tmp/session.jsonl'",
      { provider: 'openai-codex', model: 'gpt-5.5' }
    )
  })
  expect(result.limit).toBeNull()
  expect(result.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'failure' })
})

it('captures reset metadata from _omp/retry/end when OMP stops retrying a long cooldown', () => {
  const result = translateOmpTurn({
    updates: [
      {
        method: '_omp/retry/end',
        params: {
          sessionId: 'omp-session',
          attempt: 1,
          success: false,
          finalError:
            'Provider requested 6480000ms wait, exceeds retry.maxDelayMs (60000ms). Original error: You have hit your ChatGPT usage limit (plus plan). Try again in ~108 min. retry-after-ms=6480000'
        }
      }
    ],
    error: OMP_429_ERROR
  })
  expect(result.limit).toEqual({ resetsAt: AT + 1 + 6_480_000 })
})

it('keeps model prose quoting 429 lines and non-reset billing refusals out of usageLimitReached', () => {
  const quotedInSameMessage = translateOmpTurn({
    updates: [
      {
        sessionUpdate: 'agent_thought_chunk',
        messageId: 'msg-1',
        text: 'Explaining the 429 line to the user.'
      },
      {
        messageId: 'msg-1',
        text: '429 ChatGPT: The usage limit has been reached retry-after-ms=60000'
      }
    ]
  })
  expect(quotedInSameMessage.limit).toBeNull()
  expect(quotedInSameMessage.textDeltas).toEqual([
    'Explaining the 429 line to the user.',
    '429 ChatGPT: The usage limit has been reached retry-after-ms=60000'
  ])
  expect(quotedInSameMessage.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'success' })

  // OpenAI answers non-resettable `insufficient_quota` refusals with HTTP 429 too.
  const billing429Failure = translateOmpTurn({
    updates: [
      {
        messageId: 'msg-bill',
        text: '429 OpenAI: You exceeded your current quota, insufficient_quota, please add or update your payment method to continue'
      }
    ],
    error: OMP_429_ERROR
  })
  expect(billing429Failure.limit).toBeNull()
  expect(billing429Failure.textDeltas).toEqual([])
  expect(billing429Failure.statusRows.at(-1)).toMatchObject({
    tone: 'error',
    text: '429 OpenAI: You exceeded your current quota, insufficient_quota, please add or update your payment method to continue'
  })
  expect(billing429Failure.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'failure' })

  const retryEndBilling429 = translateOmpTurn({
    updates: [
      {
        method: '_omp/retry/end',
        params: {
          sessionId: 'omp-session',
          attempt: 1,
          success: false,
          finalError:
            '429 OpenAI: You exceeded your current quota, insufficient_quota, please add or update your payment method to continue'
        }
      }
    ],
    error: OMP_429_ERROR
  })
  expect(retryEndBilling429.limit).toBeNull()
  expect(retryEndBilling429.statusRows.at(-1)?.tone).toBe('error')
})

it('flushes a held one-chunk 429 reply as text when the turn ends with end_turn', () => {
  const reply = '429 Too Many Requests means the server is rate limiting you.'
  const result = translateOmpTurn({ updates: [{ messageId: 'msg-reply', text: reply }] })
  expect(result.textDeltas).toEqual([reply])
  expect(result.statusRows).toEqual([])
  expect(result.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'success' })
})
