import { describe, expect, it } from 'vitest'
import {
  ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND,
  readWholeAgentSessionFailureFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import { acpAuthenticationRequired } from '../turns/acp-prompt-failure'
import { rejectAcpPreOpenSend } from '../turns/acp-structured-turn-settlement'
import { settleAcpAgentPromptError } from '../turns/acp-agent-prompt-error'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { AcpAgentError } from '../transport/acp-errors'
import { ANTIGRAVITY_ACP_DIALECT } from './antigravity-dialect'
import {
  ANTIGRAVITY_LOST_MODELS_MESSAGE,
  antigravityExecutorErrorWords,
  isAntigravityPredictionPermissionDeniedText,
  isAntigravityUnknownModelIdError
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

  it('reads any Google API error the same way, with or without details', () => {
    expect(
      antigravityExecutorErrorWords(
        '⚠ agent executor error: generating and executing: Error 500, Message: The service is currently unavailable., Status: UNAVAILABLE, Details: []'
      )
    ).toEqual({
      failureDetail: 'Google returned an error: The service is currently unavailable.',
      failureFrame:
        '⚠ agent executor error: generating and executing: Error 500, Message: The service is currently unavailable.\nStatus: UNAVAILABLE\nDetails: []'
    })
    expect(
      antigravityExecutorErrorWords(
        '⚠ agent executor error: generating and executing: Error 401, Message: , Status: UNAUTHENTICATED'
      )
    ).toEqual({
      failureDetail: 'Google returned error 401 (UNAUTHENTICATED).',
      failureFrame:
        '⚠ agent executor error: generating and executing: Error 401, Message: \nStatus: UNAUTHENTICATED'
    })
  })

  it('names the key only when Google gives a key reason', () => {
    const consumer =
      "\u26a0 agent executor error: generating and executing: Error 403, Message: Method doesn't allow unregistered callers. Please use API Key or other form of API consumer identity to call this API., Status: PERMISSION_DENIED, Details: []"
    expect(antigravityExecutorErrorWords(consumer)?.failureDetail).toBe(
      "Google returned an error: Method doesn't allow unregistered callers. Please use API Key or other form of API consumer identity to call this API."
    )
    const expired = KEY_REJECTED.replace('API_KEY_INVALID', 'API_KEY_EXPIRED')
    expect(antigravityExecutorErrorWords(expired)?.failureDetail).toMatch(
      /^Google rejected the API key: /
    )
  })

  it('keeps a very long line as it is rather than parsing it', () => {
    const long = `\u26a0 agent executor error: ${'Error 400, Message: , Status: A, '.repeat(2_000)}Status: B`
    expect(antigravityExecutorErrorWords(long)).toBeUndefined()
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

  it('leaves lines without that shape to the notice itself', () => {
    expect(
      antigravityExecutorErrorWords(
        '⚠ agent executor error: failed to create Gemini client: failed to find default credentials'
      )
    ).toBeUndefined()
    expect(antigravityExecutorErrorWords('API key not valid. Please pass a valid API key.')).toBe(
      undefined
    )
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
  const failedRow = (text: string) => translateTurn(text).rows

  it("shows Google's sentence with the agent's whole line under Details", () => {
    const [row] = failedRow(`${KEY_REJECTED}\n`)
    expect(row).toMatchObject({
      tone: 'error',
      text: 'Google rejected the API key: API key not valid. Please pass a valid API key.',
      providerFrame: {
        provider: 'Antigravity',
        kind: 'failure-notice',
        payload: {
          head: expect.stringContaining('\nStatus: INVALID_ARGUMENT\nDetails: [map['),
          truncated: false
        }
      }
    })
  })

  it('explains media over the budget and asks for a resend, its line under Details', () => {
    // agy's line for a text-only turn after the chat's images passed its inline media budget (#69552).
    const notice =
      '\u26a0 agent executor error: generating and executing: resolving message[52] media: mediaresolve: request inline media budget exceeded: request media exceeds limit 25165824'
    const { rows, turnEnd } = translateTurn(`\n${notice}\n`)
    expect(rows).toMatchObject([
      {
        tone: 'error',
        text: "Images or videos already in this chat are over Antigravity's 24 MiB limit for one request. Send your message again to continue in a new conversation that has the earlier messages but not those attachments.",
        providerFrame: { payload: { head: notice } }
      }
    ])
    expect(turnEnd).toMatchObject({ type: 'turn.end', outcome: 'failure' })
    expect(
      antigravityExecutorErrorWords(
        '\u26a0 agent executor error: generating and executing: resolving message[3] media: mediaresolve: request inline media budget exceeded'
      )?.failureDetail
    ).toMatch(
      /^Images or videos already in this chat are over Antigravity's limit for one request\./
    )
  })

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

  it('adds the provider frame when verification details arrive after the short notice', () => {
    const notice =
      '\u26a0 agent executor error: generating and executing: Error 403, Message: Verify your account to continue., Status: PERMISSION_DENIED, Details: [map[reason:VALIDATION_REQUIRED]]'
    const { rows, turnEnd } = translateTurn('\u26a0 Verification Required', notice)
    expect(rows).toMatchObject([
      { tone: 'error', text: 'Verification Required' },
      {
        tone: 'error',
        text: 'Verification Required',
        providerFrame: { payload: { head: expect.stringContaining('reason:VALIDATION_REQUIRED') } }
      }
    ])
    expect(turnEnd).toMatchObject({ type: 'turn.end', outcome: 'failure' })
  })

  it.each([
    '\n\u26a0 PERMISSION_DENIED (code 403): Verify your account. Details: [map[reason:VALIDATION_REQUIRED validation_url:https://accounts.google.com/v3/signin/continue?plt=abc]]\n',
    '\n\u26a0 PERMISSION_DENIED (code 7): Verify your account. Details: [map[reason:VALIDATION_REQUIRED validation_url:https://accounts.google.com/v3/signin/continue?plt=abc]]\n',
    '\n\u26a0 request failed (code 403): Verify your account. Details: [map[reason:VALIDATION_REQUIRED validation_url:https://accounts.google.com/v3/signin/continue?plt=abc]]\n'
  ])(
    'classifies accepted provider verification notices and attaches their frame after the short notice: %s',
    (providerNotice) => {
      const trimmedNotice = providerNotice.trim()
      const standalone = translateTurn(providerNotice)
      expect(standalone.rows).toMatchObject([
        {
          tone: 'error',
          text: 'Verification Required',
          providerFrame: { payload: { head: trimmedNotice } }
        }
      ])
      expect(standalone.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'failure' })

      const upgraded = translateTurn('\u26a0 Verification Required', providerNotice)
      expect(upgraded.rows).toMatchObject([
        { tone: 'error', text: 'Verification Required' },
        {
          tone: 'error',
          text: 'Verification Required',
          providerFrame: { payload: { head: trimmedNotice } }
        }
      ])
      expect(upgraded.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'failure' })
    }
  )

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

  it('keeps other failure notices as they were, with no Details', () => {
    const notice =
      '⚠ agent executor error: failed to create Gemini client: failed to find default credentials'
    const [row] = failedRow(notice)
    expect(row?.text).toBe(notice)
    expect(row && 'providerFrame' in row && row.providerFrame).toBeFalsy()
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

  it('retires the connection when the planning model is missing', () => {
    const detail =
      'failed to construct executor: plan model not specified; you must specify a valid model'
    const notice = `⚠ ${detail}`
    const { lost } = translateNotice(notice)
    expect(lost?.message).toBe(notice)
    expect(ANTIGRAVITY_ACP_DIALECT.replacesPoisonedSession?.(lost!, true)).toBe(false)
    const rpcError = new AcpAgentError(-32603, 'Internal error', { details: detail })
    expect(ANTIGRAVITY_ACP_DIALECT.sessionLost?.(rpcError, 'root')).toBe(true)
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

  it('fails a turn when a 404 NOT_FOUND notice arrives mid-turn after partial output', () => {
    const lane = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    lane.openPrompt('prompt-1', 1)
    const partial = lane.notification(
      'session/update',
      {
        sessionId: 'root',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Checking files...' }
        }
      },
      2
    )
    const failure = lane.notification(
      'session/update',
      {
        sessionId: 'root',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: '\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n'
          }
        }
      },
      3
    )
    const endEvents = lane.promptResult('prompt-1', { stopReason: 'end_turn' }, 4)
    expect(partial).toContainEqual(
      expect.objectContaining({ type: 'text.delta', text: 'Checking files...' })
    )
    expect([...failure, ...endEvents]).toContainEqual(
      expect.objectContaining({
        type: 'item.update',
        body: expect.objectContaining({
          kind: 'status',
          tone: 'error',
          text: '⚠ NOT_FOUND (code 404): Requested entity was not found.'
        })
      })
    )
    expect(endEvents.find((event) => event.type === 'turn.end')).toMatchObject({
      outcome: 'failure'
    })
  })

  it('classifies RESOURCE_EXHAUSTED (code 429) notices as rate-limit failures', () => {
    const { rows, textDeltas, turnEnd } = translateTurn(
      '\n⚠ RESOURCE_EXHAUSTED (code 429): You exceeded your current quota. Please retry in 30s.\n'
    )
    expect(textDeltas).toEqual([])
    expect(rows[0]).toMatchObject({
      tone: 'warning',
      failure: { kind: 'usageLimitReached' }
    })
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

  it('keeps framed notices as failures across tool status updates, wakeups, and blank chunks, while flushing on new model output', () => {
    const notice = '\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n'
    const followup = '\nThis happens when the model handle expires.'
    const prose = translateTurn(notice, followup)
    expect(prose.rows).toEqual([])
    expect(prose.textDeltas).toEqual([notice, followup])
    expect(prose.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'success' })

    // Even a session-loss-shaped notice followed by prose must not retire the session.
    const poisonedQuote =
      '\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found\n'
    const quotedLoss = translateTurn(poisonedQuote, 'That means the session had a stale model.')
    expect(quotedLoss.rows).toEqual([])
    expect(quotedLoss.lost).toBeUndefined()
    expect(quotedLoss.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'success' })

    // A new tool call after a framed warning proves the model kept running; a background tool_call_update does not.
    const continued = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    continued.openPrompt('prompt-1', 1)
    expect(
      continued.notification(
        'session/update',
        {
          sessionId: 'root',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: notice } }
        },
        2
      )
    ).toEqual([])
    const toolEvents = continued.notification(
      'session/update',
      {
        sessionId: 'root',
        update: { sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'Read file' }
      },
      3
    )
    expect(toolEvents.find((event) => event.type === 'text.delta')).toMatchObject({ text: notice })
    expect(
      continued
        .promptResult('prompt-1', { stopReason: 'end_turn' }, 4)
        .find((e) => e.type === 'turn.end')
    ).toMatchObject({ outcome: 'success' })

    const bgFailed = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    bgFailed.openPrompt('prompt-bg', 1)
    bgFailed.notification(
      'session/update',
      {
        sessionId: 'root',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '\n⚠ UNAVAILABLE (code 503): Service unavailable.\n' }
        }
      },
      2
    )
    bgFailed.notification(
      'session/update',
      {
        sessionId: 'root',
        update: { sessionUpdate: 'tool_call_update', toolCallId: 'bg-1', status: 'completed' }
      },
      3
    )
    bgFailed.notification(
      'session/update',
      {
        sessionId: 'root',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n' } }
      },
      4
    )
    const bgEnd = bgFailed.promptResult('prompt-bg', { stopReason: 'end_turn' }, 5)
    expect(bgEnd.find((e) => e.type === 'item.update')).toMatchObject({
      body: {
        kind: 'status',
        tone: 'error',
        text: '⚠ UNAVAILABLE (code 503): Service unavailable.'
      }
    })
    expect(bgEnd.find((e) => e.type === 'turn.end')).toMatchObject({ outcome: 'failure' })
  })

  it('classifies fresh keyed framed notices (including session loss) while keeping unframed and inline mid-line warning chunks as text', () => {
    // Captured agy 1.5.28 ERROR_MESSAGE wire shape: messageId `step-<N>` + `\n⚠ ...\n` frame.
    const freshKeyed = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    freshKeyed.openPrompt('prompt-1', 1)
    expect(
      freshKeyed.notification(
        'session/update',
        {
          sessionId: 'root',
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId: 'step-1',
            content: { type: 'text', text: `\n${KEY_REJECTED}\n` }
          }
        },
        2
      )
    ).toEqual([])
    const freshEnd = freshKeyed.promptResult('prompt-1', { stopReason: 'end_turn' }, 3)
    expect(freshEnd.find((e) => e.type === 'item.update')).toMatchObject({
      body: {
        kind: 'status',
        tone: 'error',
        text: 'Google rejected the API key: API key not valid. Please pass a valid API key.'
      }
    })
    expect(freshEnd.find((e) => e.type === 'turn.end')).toMatchObject({ outcome: 'failure' })

    // A keyed corrupted-thought-signature notice still triggers session replacement.
    const corrupted = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    corrupted.openPrompt('prompt-corrupt', 1)
    const corruptedNotice =
      '\n⚠ INVALID_ARGUMENT (code 400): Corrupted thought signature in history.\n'
    expect(
      corrupted.notification(
        'session/update',
        {
          sessionId: 'root',
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId: 'step-3',
            content: { type: 'text', text: corruptedNotice }
          }
        },
        2
      )
    ).toEqual([])
    const lost = corrupted.failures.takeSessionLoss()
    expect(lost?.message).toBe(corruptedNotice.trim())
    expect(ANTIGRAVITY_ACP_DIALECT.replacesPoisonedSession?.(lost!, true)).toBe(true)
    expect(
      corrupted
        .promptResult('prompt-corrupt', { stopReason: 'end_turn' }, 3)
        .find((e) => e.type === 'turn.end')
    ).toMatchObject({ outcome: 'failure' })

    // An unframed keyed chunk stays assistant text even on a fresh messageId.
    const unframedKeyed = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    unframedKeyed.openPrompt('prompt-3', 1)
    const unframed = unframedKeyed.notification(
      'session/update',
      {
        sessionId: 'root',
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'step-2',
          content: { type: 'text', text: '⚠ agent executor error: timeout' }
        }
      },
      2
    )
    expect(unframed.flatMap((event) => (event.type === 'text.delta' ? [event.text] : []))).toEqual([
      '⚠ agent executor error: timeout'
    ])
    expect(
      unframedKeyed
        .promptResult('prompt-3', { stopReason: 'end_turn' }, 3)
        .find((e) => e.type === 'turn.end')
    ).toMatchObject({ outcome: 'success' })

    const inline = translateTurn('The log contained ', '⚠ agent executor error: timeout')
    expect(inline.rows).toEqual([])
    expect(inline.textDeltas).toEqual(['The log contained ', '⚠ agent executor error: timeout'])
    expect(inline.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'success' })

    // Legacy agy 1.5.5 executor notices (trailing newline or after a usage_update step boundary) still fail.
    const legacy = translateTurn('Checking files...', `${KEY_REJECTED}\n`)
    expect(legacy.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'failure' })
    expect(legacy.rows).toHaveLength(1)
  })

  it('reports pending session loss once when taken before promptResult and flushes pending notices on cancel', () => {
    const lane = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    lane.openPrompt('prompt-1', 1)
    const poisoned =
      '\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found\n'
    lane.notification(
      'session/update',
      {
        sessionId: 'root',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: poisoned } }
      },
      2
    )
    // Mirrors AcpStructuredTurnFlight.onResult taking session loss right before promptResult.
    expect(lane.failures.takeSessionLoss()?.message).toBe(poisoned.trim())
    const endEvents = lane.promptResult('prompt-1', { stopReason: 'end_turn' }, 3)
    expect(endEvents.find((event) => event.type === 'turn.end')).toMatchObject({
      outcome: 'failure'
    })
    expect(lane.failures.takeSessionLoss()).toBeUndefined()

    const cancelled = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    cancelled.openPrompt('prompt-2', 1)
    const notice = '\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n'
    cancelled.notification(
      'session/update',
      {
        sessionId: 'root',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: notice } }
      },
      2
    )
    const cancelEnd = cancelled.promptResult('prompt-2', { stopReason: 'cancelled' }, 3, 'stop')
    expect(cancelEnd.flatMap((event) => (event.type === 'text.delta' ? [event.text] : []))).toEqual(
      [notice]
    )
    expect(cancelEnd.find((event) => event.type === 'turn.end')).toMatchObject({
      outcome: 'cancellation'
    })
  })

  it('keeps retry notices as warning rows that still settle as success after recovery', () => {
    const lane = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    lane.openPrompt('prompt-1', 1)
    const retryEvents = lane.notification(
      'session/update',
      {
        sessionId: 'root',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '\n⚠ Model produced invalid output.\n' }
        }
      },
      2
    )
    const replyEvents = lane.notification(
      'session/update',
      {
        sessionId: 'root',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } }
      },
      3
    )
    const endEvents = lane.promptResult('prompt-1', { stopReason: 'end_turn' }, 4)
    expect(retryEvents).toContainEqual(
      expect.objectContaining({
        type: 'item.update',
        body: expect.objectContaining({ kind: 'status', tone: 'warning' })
      })
    )
    expect(replyEvents).toContainEqual(
      expect.objectContaining({ type: 'text.delta', text: 'Done.' })
    )
    expect(endEvents.find((event) => event.type === 'turn.end')).toMatchObject({
      outcome: 'success'
    })
  })

  it.each([
    new AcpAgentError(-32603, 'Internal error', {
      details:
        'failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found'
    }),
    new AcpAgentError(-32603, 'unknown model key MODEL_PLACEHOLDER_M532: model not found', {
      details: 'Internal error'
    })
  ])(
    'recognizes unknown model key RPC errors in data or message and keeps the saved session',
    (err) => {
      expect(ANTIGRAVITY_ACP_DIALECT.sessionLost?.(err, 'root')).toBe(true)
      expect(ANTIGRAVITY_ACP_DIALECT.promptErrorDetail?.(err)).toBe(ANTIGRAVITY_LOST_MODELS_MESSAGE)
      expect(ANTIGRAVITY_ACP_DIALECT.replacesPoisonedSession?.(err, true)).toBe(false)
    }
  )

  it('matches refused exact, hyphen, and colon variants without false-matching unrelated prefixes', () => {
    expect(
      isAntigravityUnknownModelIdError(
        'Unknown model ID: magpie/copilot/claude-opus-4-6:low',
        'magpie/copilot/claude-opus-4-6'
      )
    ).toBe(true)
    expect(
      isAntigravityUnknownModelIdError(
        'Invalid params: Unknown model ID: magpie/copilot/claude-opus-4-6:high.',
        'magpie/copilot/claude-opus-4-6'
      )
    ).toBe(true)
    expect(
      isAntigravityUnknownModelIdError('Unknown model ID: gemini-4-neon-high', 'gemini-4-neon')
    ).toBe(true)
    expect(
      isAntigravityUnknownModelIdError('Unknown model ID: gemini-4-neon', 'gemini-4-neon')
    ).toBe(true)
    expect(
      isAntigravityUnknownModelIdError('Unknown model ID: gemini-4-neon2', 'gemini-4-neon')
    ).toBe(false)
    expect(
      isAntigravityUnknownModelIdError('Unknown model ID: gemini-4-neon:', 'gemini-4-neon')
    ).toBe(false)
    expect(
      isAntigravityUnknownModelIdError('Unknown model ID: gemini-4-neon-', 'gemini-4-neon')
    ).toBe(false)
    expect(
      isAntigravityUnknownModelIdError(
        'Unknown model ID: MODEL_PLACEHOLDER_M532',
        'MODEL_PLACEHOLDER_M532'
      )
    ).toBe(false)
  })

  it('classifies exact 403 PERMISSION_DENIED aiplatform.endpoints.predict notices, RPC errors, and pre-open rejections without auth or usage facts', () => {
    const predictNotice =
      "\u26a0 agent executor error: generating and executing: Error 403, Message: Permission 'aiplatform.endpoints.predict' denied on resource '//aiplatform.googleapis.com/projects/demo/locations/global/publishers/google/models/gemini'. , Status: PERMISSION_DENIED, Details: [map[reason:IAM_PERMISSION_DENIED]]"
    const { rows, turnEnd } = translateTurn(`\n${predictNotice}\n`)
    expect(turnEnd).toMatchObject({ type: 'turn.end', outcome: 'failure' })
    expect(rows).toMatchObject([
      {
        tone: 'error',
        text: expect.stringContaining("Permission 'aiplatform.endpoints.predict' denied"),
        providerFrame: {
          provider: 'Antigravity',
          kind: ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND,
          payload: { head: expect.stringContaining('aiplatform.endpoints.predict') }
        }
      }
    ])
    expect(rows[0]).not.toHaveProperty('failure')

    // Transient notice followed by substantive assistant output stays text and succeeds.
    const recovered = translateTurn(`\n${predictNotice}\n`, 'Here is the real reply.')
    expect(recovered.rows).toEqual([])
    expect(recovered.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'success' })

    // Quoted assistant prose with blank line is never misclassified.
    const quoted = translateTurn(`\n${predictNotice}\n\nThat was the error output.`)
    expect(quoted.rows).toEqual([])
    expect(quoted.turnEnd).toMatchObject({ type: 'turn.end', outcome: 'success' })

    // Prompt RPC error marks frame kind before truncation and keeps acpAuthenticationRequired false.
    const longRpcDetails = `Cloud Code Assist API error (403): {"error":{"code":403,"message":"${'x'.repeat(700)} Permission 'aiplatform.endpoints.predict' denied","status":"PERMISSION_DENIED"}}`
    const rpcErr = new AcpAgentError(-32603, 'Internal error', { details: longRpcDetails })
    expect(acpAuthenticationRequired(ANTIGRAVITY_ACP_DIALECT, rpcErr)).toBe(false)

    const lane = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    lane.openPrompt('prompt-rpc', 1)
    const rpcEvents = lane.promptFailed('prompt-rpc', rpcErr, 2)
    const rpcRows = rpcEvents.flatMap((e) =>
      e.type === 'item.update' && e.body.kind === 'status' ? [e.body] : []
    )
    expect(rpcRows).toMatchObject([
      {
        tone: 'error',
        providerFrame: { kind: ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND }
      }
    ])

    // Real pre-open provider rejection preserves predictionPermissionDenied even when detail truncates.
    const preOpenLane = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    let rejected: unknown
    rejectAcpPreOpenSend(
      {
        dialect: ANTIGRAVITY_ACP_DIALECT,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rejectAcpPreOpenSend only reads lane.translator.
        lane: { translator: preOpenLane } as never
      },
      { reject: (_id, fact) => (rejected = fact) },
      'prompt-reject',
      rpcErr
    )
    expect(rejected).toMatchObject({
      kind: 'providerRejected',
      predictionPermissionDenied: true
    })
    expect(readWholeAgentSessionFailureFact(rejected)).toEqual(rejected)

    const injectedDialect = { ...ANTIGRAVITY_ACP_DIALECT, injectedPromptIdentity: true as const }
    const deferredLane = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: injectedDialect,
      agentName: 'Antigravity'
    })
    deferredLane.openPrompt('prompt-deferred', 1)
    const settled = settleAcpAgentPromptError(
      {
        dialect: injectedDialect,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settleAcpAgentPromptError only reads lane.translator.
        lane: { translator: deferredLane } as never,
        now: () => 2
      },
      'prompt-deferred',
      rpcErr
    )
    expect('rejection' in settled).toBe(true)
    if ('rejection' in settled) {
      expect(settled.rejection.kind).toBe('providerRejected')
      expect(settled.rejection.predictionPermissionDenied).toBe(true)
      expect(readWholeAgentSessionFailureFact(settled.rejection)).toEqual(settled.rejection)
    }

    // Precedence & exclusions: validation, rejected key, unrelated 403, superstring permission.
    for (const ignored of [
      `${predictNotice} reason:VALIDATION_REQUIRED`,
      `${predictNotice} reason:API_KEY_INVALID`,
      'Error 403, Message: Permission aiplatform.endpoints.predictBatch denied, Status: PERMISSION_DENIED',
      'Error 403, Message: Forbidden, Status: PERMISSION_DENIED',
      'Error 400, Message: aiplatform.endpoints.predict denied, Status: PERMISSION_DENIED'
    ]) {
      expect(isAntigravityPredictionPermissionDeniedText(ignored)).toBe(false)
    }
  })
})
