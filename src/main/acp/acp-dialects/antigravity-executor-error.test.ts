import { describe, expect, it } from 'vitest'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { AcpAgentError } from '../transport/acp-errors'
import { ANTIGRAVITY_ACP_DIALECT } from './antigravity-dialect'
import {
  ANTIGRAVITY_LOST_MODELS_MESSAGE,
  antigravityExecutorErrorWords,
  isAntigravitySuspendedText
} from './antigravity-executor-error'

const KEY_DETAILS =
  '[map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:googleapis.com metadata:map[service:generativelanguage.googleapis.com] reason:API_KEY_INVALID] map[@type:type.googleapis.com/google.rpc.LocalizedMessage locale:en-US message:API key not valid. Please pass a valid API key.]]'
// agy 1.5.5's line for a rejected Gemini API key, as a real chat received it.
const KEY_REJECTED = `⚠ agent executor error: generating and executing: Error 400, Message: API key not valid. Please pass a valid API key., Status: INVALID_ARGUMENT, Details: ${KEY_DETAILS}`

describe('antigravityExecutorErrorWords', () => {
  it("leads a rejected key with Google's sentence and keeps the whole line, broken at Status and Details", () => {
    expect(antigravityExecutorErrorWords(KEY_REJECTED)).toEqual({
      failureDetail: 'Google rejected the API key: API key not valid. Please pass a valid API key.',
      failureFrame: [
        '⚠ agent executor error: generating and executing: Error 400, Message: API key not valid. Please pass a valid API key.',
        'Status: INVALID_ARGUMENT',
        `Details: ${KEY_DETAILS}`
      ].join('\n')
    })
  })

  it('fails fast on a near-limit line built to make the parse backtrack', () => {
    const lead = '\u26a0 agent executor error: '
    for (const unit of [
      'Error 400, Message: , Status: A, ',
      ', Status: A',
      'Error 400, Message: '
    ]) {
      const line = `${lead}${unit.repeat(Math.floor((16_000 - lead.length) / unit.length))}x`
      expect(line.length).toBeLessThanOrEqual(16_384)
      const started = performance.now()
      antigravityExecutorErrorWords(line)
      expect(performance.now() - started).toBeLessThan(100)
    }
  })
})

describe('Antigravity failed-turn row for a Google API error', () => {
  const translateTurn = (...messages: string[]) => {
    const lane = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    lane.openPrompt('prompt-1', 1)
    const noticeEvents = messages.flatMap((text, index) =>
      lane.notification(
        'session/update',
        {
          sessionId: 'root',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
        },
        index + 2
      )
    )
    const endEvents = lane.promptResult('prompt-1', { stopReason: 'end_turn' }, messages.length + 2)
    const allEvents = [...noticeEvents, ...endEvents]
    const rows = allEvents.flatMap((event) =>
      event.type === 'item.update' && event.body.kind === 'status' ? [event.body] : []
    )
    const textDeltas = allEvents.flatMap((event) =>
      event.type === 'text.delta' ? [event.text] : []
    )
    const turnEnd = endEvents.find((event) => event.type === 'turn.end')
    return { rows, textDeltas, turnEnd, lost: lane.failures.takeSessionLoss() }
  }
  const translateNotice = (text: string) => translateTurn(text)

  it('fails the turn for a standalone verification notice while keeping quoted prose', () => {
    const notice = '\u26a0\ufe0f Verification Required'
    const blocked = translateTurn(`\n${notice}\n`)
    expect(blocked.textDeltas).toEqual([])
    expect(blocked.rows).toMatchObject([{ tone: 'error', text: 'Verification Required' }])
    expect(blocked.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'failure' })

    const prose = `\n${notice}\n\nThis is what the login page says.`
    const quoted = translateTurn(prose)
    expect(quoted.rows).toEqual([])
    expect(quoted.textDeltas).toEqual([prose])
  })

  it('classifies prompt RPC VALIDATION_REQUIRED errors with their frame', () => {
    const lane = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    lane.openPrompt('prompt-1', 1)
    const rpcDetails =
      'Cloud Code Assist API error (403): {"error":{"code":403,"message":"Verify your account.","status":"PERMISSION_DENIED","details":[{"reason":"VALIDATION_REQUIRED","metadata":{"validation_url":"https://accounts.google.com/v3/signin/continue?plt=abc"}}]}}'
    const failedEvents = lane.promptFailed(
      'prompt-1',
      new AcpAgentError(-32603, 'Internal error', { details: rpcDetails }),
      2
    )
    const failedRows = failedEvents.flatMap((event) =>
      event.type === 'item.update' && event.body.kind === 'status' ? [event.body] : []
    )
    expect(failedRows).toMatchObject([
      {
        tone: 'error',
        text: 'Verification Required',
        providerFrame: {
          payload: { head: expect.stringContaining('"reason":"VALIDATION_REQUIRED"') }
        }
      }
    ])
  })

  it.each([
    '⚠ agent executor error: generating and executing: unknown model key MODEL_PLACEHOLDER_M532: model not found',
    '⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found'
  ])('fails the turn and keeps the saved session on an unknown model key notice: %s', (notice) => {
    const {
      rows: [row],
      lost
    } = translateNotice(notice)
    expect(row).toMatchObject({
      tone: 'error',
      text: ANTIGRAVITY_LOST_MODELS_MESSAGE,
      providerFrame: { payload: { head: notice } }
    })
    expect(lost?.message).toBe(notice)
    expect(ANTIGRAVITY_ACP_DIALECT.replacesPoisonedSession?.(lost!, true)).toBe(false)
  })

  it.each([
    '\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n',
    '\n⚠ There was a network issue connecting to the server, please try again.\n',
    '\n⚠ INVALID_ARGUMENT (code 400): * GenerateContentRequest.tools[0].function_declarations[0].parameters: invalid schema\n',
    '\n⚠ INVALID_ARGUMENT (code 400): * GenerateContentRequest.tools[0]: bad\n* GenerateContentRequest.tools[1]: missing\n',
    '\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found\n',
    '\n⚠ UNAUTHENTICATED (code 401): Request had invalid authentication credentials.\n',
    '\n⚠ PERMISSION_DENIED (code 403): Caller does not have permission\n',
    '\n⚠ INTERNAL (code 500): Internal error encountered.\n',
    '\n⚠ UNAVAILABLE (code 503): The service is currently unavailable.\n',
    '\n⚠ DEADLINE_EXCEEDED (code 504): Deadline exceeded.\n',
    '\n⚠ request failed (code 502): Bad Gateway\n',
    '\n⚠ request failed with empty body (code 502)\n',
    '\n⚠ request failed with status 503: Service Unavailable\n'
  ])('fails turns ending with end_turn on provider/executor notice: %s', (notice) => {
    const { rows, textDeltas, turnEnd } = translateTurn(notice)
    expect(textDeltas).toEqual([])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ tone: 'error' })
    expect(turnEnd).toMatchObject({ type: 'turn.end', outcome: 'failure' })
  })

  it.each([
    '⚠ NOT_FOUND (code 404): Requested entity was not found.',
    '⚠ request failed (code 502): Bad Gateway',
    '⚠ request failed with empty body (code 502)',
    '⚠ request failed with status 503: Service Unavailable',
    '⚠ There was a network issue connecting to the server, please try again.',
    '⚠ NOT_FOUND (code 404): Requested entity was not found.\n\nThis happens when the model handle expires.',
    '\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n\nThis happens when the model handle expires.\n',
    '⚠ agent executor error: timeout\n\nHere is how we handle that error in tests.',
    '⚠ There was a network issue connecting to the server, please try again.\n\nThis is the error the server showed.',
    'The log contained ⚠ NOT_FOUND (code 404): Requested entity was not found.',
    '```\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n```',
    '> ⚠ INVALID_ARGUMENT (code 400): bad request',
    '- ⚠ failed to construct executor: unknown model key',
    '⚠ Warning: 404 NOT_FOUND can happen if the resource was deleted.',
    '⚠ NOT_FOUND (code 200): not an error status'
  ])('keeps ordinary assistant replies mentioning ⚠ as successful text: %s', (reply) => {
    const { rows, textDeltas, turnEnd } = translateTurn(reply)
    expect(rows).toEqual([])
    expect(textDeltas).toEqual([reply])
    expect(turnEnd).toMatchObject({ type: 'turn.end', outcome: 'success' })
  })
  it('passes raw prompt RPC message and details to onFailureText without changing the chat row', () => {
    const lane = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    const observed: string[] = []
    lane.failures.onFailureText = (text) => observed.push(text)

    lane.openPrompt('prompt-json', 1)
    const jsonEvents = lane.promptFailed(
      'prompt-json',
      new AcpAgentError(-32603, 'Internal error', {
        details:
          'Cloud Code Assist API error (403): {"error":{"code":403,"message":"Forbidden","status":"PERMISSION_DENIED","details":[{"reason":"TOS_VIOLATION"}]}}'
      }),
      2
    )
    const jsonRows = jsonEvents.flatMap((event) =>
      event.type === 'item.update' && event.body.kind === 'status' ? [event.body] : []
    )
    expect(jsonRows).toEqual([{ kind: 'status', tone: 'error', text: 'Forbidden' }])
    expect(observed).toHaveLength(1)
    expect(isAntigravitySuspendedText(observed[0])).toBe(true)

    lane.openPrompt('prompt-msg', 3)
    const msgEvents = lane.promptFailed(
      'prompt-msg',
      new AcpAgentError(
        -32603,
        'Antigravity has been disabled in this account for violation of Terms of Service.',
        { details: 'Request failed' }
      ),
      4
    )
    const msgRows = msgEvents.flatMap((event) =>
      event.type === 'item.update' && event.body.kind === 'status' ? [event.body] : []
    )
    expect(msgRows).toEqual([{ kind: 'status', tone: 'error', text: 'Request failed' }])
    expect(observed).toHaveLength(2)
    expect(isAntigravitySuspendedText(observed[1])).toBe(true)
  })

  it('observes raw prompt RPC suspension words once after a plain 403 warning without changing rows', () => {
    const lane = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    const observed: string[] = []
    lane.failures.onFailureText = (text) => observed.push(text)

    lane.openPrompt('prompt-warn-then-rpc', 1)
    const warnEvents = lane.notification(
      'session/update',
      {
        sessionId: 'root',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '\n⚠ PERMISSION_DENIED (code 403): Forbidden\n' }
        }
      },
      2
    )
    const failedEvents = lane.promptFailed(
      'prompt-warn-then-rpc',
      new AcpAgentError(-32603, 'Internal error', {
        details:
          'Cloud Code Assist API error (403): {"error":{"code":403,"message":"Forbidden","status":"PERMISSION_DENIED","details":[{"reason":"TOS_VIOLATION"}]}}'
      }),
      3
    )
    const rows = [...warnEvents, ...failedEvents].flatMap((event) =>
      event.type === 'item.update' && event.body.kind === 'status' ? [event.body] : []
    )
    expect(rows).toEqual([
      { kind: 'status', tone: 'error', text: '⚠ PERMISSION_DENIED (code 403): Forbidden' }
    ])
    expect(observed).toHaveLength(2)
    expect(observed.filter(isAntigravitySuspendedText)).toHaveLength(1)
  })
})

describe('isAntigravitySuspendedText', () => {
  it.each([
    [
      'RPC status 403 framing',
      '⚠ PERMISSION_DENIED (code 403): Antigravity has been disabled in this account for violation of Terms of Service.',
      true
    ],
    [
      'executor error 403 framing',
      '⚠ agent executor error: generating and executing: Error 403, Message: Antigravity has been disabled in this account for violation of Terms of Service., Status: PERMISSION_DENIED, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:cloudcode-pa.googleapis.com reason:TOS_VIOLATION]]',
      true
    ],
    [
      'code-less sentence',
      'Antigravity has been disabled in this account for violation of Terms of Service.',
      true
    ],
    [
      'sentence with mixed case and whitespace',
      'DISABLED\n  in\tthis account for violation of terms of service.',
      true
    ],
    [
      'JSON TOS_VIOLATION with 403',
      'Cloud Code Assist API error (403): {"error":{"code":403,"message":"Forbidden","status":"PERMISSION_DENIED","details":[{"reason":"TOS_VIOLATION"}]}}',
      true
    ],
    [
      'Go map TOS_VIOLATION with Error 403',
      '⚠ agent executor error: generating and executing: Error 403, Message: Forbidden, Status: PERMISSION_DENIED, Details: [map[reason:TOS_VIOLATION]]',
      true
    ],
    [
      'verification required',
      'Cloud Code Assist API error (403): {"error":{"code":403,"message":"Verify your account.","status":"PERMISSION_DENIED","details":[{"reason":"VALIDATION_REQUIRED"}]}}',
      false
    ],
    [
      'prediction permission denied',
      "⚠ PERMISSION_DENIED (code 403): Permission 'aiplatform.endpoints.predict' denied on resource",
      false
    ],
    ['generic 403', '⚠ PERMISSION_DENIED (code 403): Caller does not have permission', false],
    ['TOS_VIOLATION without 403', 'Details: [map[reason:TOS_VIOLATION]]', false],
    [
      'missing plan model',
      '⚠ failed to construct executor: plan model not specified; you must specify a valid model',
      false
    ],
    [
      'quota exhausted',
      '⚠ RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model.',
      false
    ],
    [
      'oversized input',
      `${'x'.repeat(16_385)} disabled in this account for violation of Terms of Service`,
      false
    ]
  ])('classifies %s as %s', (_label, text, expected) => {
    expect(isAntigravitySuspendedText(text)).toBe(expected)
  })
})
