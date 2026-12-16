import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { readAgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'
import { ClaudeAssistantFailures, claudeAuthRetryStatus } from './claude-assistant-failures'

const SESSION = 'claude-session-1'

function claudeChat(options?: { externalAuth?: () => boolean }) {
  const items: AgentJournalRenderItem[] = []
  const journal = createClaudeJournalTranslator({
    sink: {
      appendItem: (identity, body) => {
        const itemId = agentJournalItemKey(identity)
        const existing = items.find((item) => item.itemId === itemId)
        if (existing) {
          existing.body = body
        } else {
          items.push({ itemId, sequence: items.length + 1, revision: 1, observedAt: 1_000, body })
        }
      },
      appendTombstone: () => {},
      publish: () => {}
    },
    ...(options?.externalAuth ? { externalAuth: options.externalAuth } : {})
  })
  const send = (message: Record<string, unknown>, startsTurn?: true) =>
    journal.handle({
      type: 'message',
      sessionId: 'orca',
      observedAt: 1_000,
      message: { session_id: SESSION, parent_tool_use_id: null, ...message },
      ...(startsTurn ? { startsTurn } : {})
    })
  send(
    {
      type: 'user',
      uuid: 'prompt-1',
      message: { role: 'user', content: [{ type: 'text', text: 'hi' }] }
    },
    true
  )
  return { items, send }
}

// Claude refreshes the login before attempt 2; a 401 still retried at attempt 3 is the blind loop.
const retry = (status: number, attempt = 3) => ({
  type: 'system',
  subtype: 'api_retry',
  attempt,
  max_retries: 10,
  error_status: status,
  error: 'authentication_failed'
})

// The result Claude ends a turn with once Orca interrupts it.
const interrupted = {
  type: 'result',
  subtype: 'error_during_execution',
  is_error: true,
  terminal_reason: 'aborted_streaming',
  num_turns: 1
}

const turnOutcome = (items: AgentJournalRenderItem[]) =>
  items.map((item) => readAgentJournalTurn(item.body)).find(Boolean)?.outcome
const failureKinds = (items: AgentJournalRenderItem[]) =>
  items.flatMap((item) =>
    item.body.kind === 'status' && item.body.tone === 'error'
      ? [readAgentSessionFailureFact('failure' in item.body ? item.body.failure : undefined)?.kind]
      : []
  )

it('ends a turn Orca interrupted on a 401 retry as a sign-in failure', () => {
  const { items, send } = claudeChat()
  send(retry(401))
  send(interrupted)
  expect(failureKinds(items)).toEqual(['notSignedIn'])
  expect(turnOutcome(items)).toBe('failure')
})

it('leaves a turn whose retries were for a temporary error as Claude ended it', () => {
  const { items, send } = claudeChat()
  send(retry(529))
  send(interrupted)
  expect(failureKinds(items)).toEqual([])
  expect(turnOutcome(items)).toBe('cancellation')
})

it("never fails a later turn with an earlier turn's credential retry", () => {
  const { items, send } = claudeChat()
  send(retry(401))
  // The turn ends on idle, with no result to read the retry.
  send({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  send(
    {
      type: 'user',
      uuid: 'prompt-2',
      message: { role: 'user', content: [{ type: 'text', text: 'again' }] }
    },
    true
  )
  send(interrupted)
  expect(failureKinds(items)).toEqual([])
})

it("leaves Claude its own login refresh: a 401 is stopped only once it outlives Claude's refresh", () => {
  expect(claudeAuthRetryStatus(retry(401, 1))).toBeNull()
  expect(claudeAuthRetryStatus(retry(401, 2))).toBeNull()
  expect(claudeAuthRetryStatus(retry(401, 3))).toBe(401)
  expect(claudeAuthRetryStatus(retry(403, 1))).toBe(403)
})

it("words a later turn's own sign-in failure, not an earlier turn's denial", () => {
  const { items, send } = claudeChat()
  send(retry(403))
  send({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  send(
    {
      type: 'user',
      uuid: 'prompt-2',
      message: { role: 'user', content: [{ type: 'text', text: 'again' }] }
    },
    true
  )
  // Claude's own verdict on a dead login, as it streams it.
  send({
    type: 'assistant',
    error: 'authentication_failed',
    api_error_status: 401,
    uuid: 'assistant-2',
    message: {
      id: 'msg_2',
      role: 'assistant',
      model: '<synthetic>',
      content: [
        {
          type: 'text',
          text: 'Failed to authenticate. API Error: 401 OAuth access token is invalid.'
        }
      ]
    }
  })
  expect(failureKinds(items)).toEqual(['notSignedIn'])
})

it('fails an interrupted turn whose sign-in notice Claude wrote before the result', () => {
  const { items, send } = claudeChat()
  send(retry(401))
  send({
    type: 'assistant',
    error: 'authentication_failed',
    api_error_status: 401,
    uuid: 'assistant-1',
    message: {
      id: 'msg_1',
      role: 'assistant',
      model: '<synthetic>',
      content: [{ type: 'text', text: 'Failed to authenticate. API Error: 401' }]
    }
  })
  send(interrupted)
  expect(failureKinds(items)).toEqual(['notSignedIn'])
  expect(turnOutcome(items)).toBe('failure')
})

const UPSTREAM_403 =
  'Failed to authenticate. API Error: 403 ChatGPT: a web page, not an API reply: “Unable to load site Please try again later…” (HTTP 403)'

const UPSTREAM_401_API_ERROR =
  '401 {"trace_id":"trace-1","error":{"code":"api_error","message":"Service is temporarily unavailable, please retry later."}}'

const authAssistant = (
  uuid: string,
  text: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> => ({
  type: 'assistant',
  error: 'authentication_failed',
  is_api_error_message: true,
  uuid,
  user_message_uuid: 'prompt-1',
  message: {
    id: `msg_${uuid}`,
    role: 'assistant',
    model: '<synthetic>',
    content: [{ type: 'text', text }]
  },
  ...extra
})

const errResult = (
  status: number | null,
  result: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> => ({
  type: 'result',
  subtype: 'success',
  is_error: true,
  api_error_status: status,
  result,
  user_message_uuid: 'prompt-1',
  num_turns: 1,
  ...extra
})

const failureTexts = (items: AgentJournalRenderItem[]) =>
  items.flatMap((item) =>
    item.body.kind === 'status' && item.body.tone === 'error' ? [item.body.text] : []
  )

const failureDetails = (items: AgentJournalRenderItem[]) =>
  items.flatMap((item) =>
    item.body.kind === 'status' && item.body.tone === 'error'
      ? [
          readAgentSessionFailureFact('failure' in item.body ? item.body.failure : undefined)
            ?.detail?.text
        ]
      : []
  )

it('classifies HTTP 403, subagent 403, and transcript camelCase apiErrorStatus 403 as providerResponseFailed', () => {
  const { items, send } = claudeChat()
  send(authAssistant('a-403', UPSTREAM_403))
  send(authAssistant('a-sub-403', UPSTREAM_403, { parent_tool_use_id: 'toolu_subagent_1' }))
  send(authAssistant('a-transcript-403', 'Failed to authenticate.', { apiErrorStatus: 403 }))
  send(errResult(403, UPSTREAM_403))
  expect(failureKinds(items)).toEqual([
    'providerResponseFailed',
    'providerResponseFailed',
    'providerResponseFailed'
  ])
  expect(failureTexts(items)[0]).toContain('API Error: 403 ChatGPT')
  expect(failureTexts(items).every((text) => !text.includes('claude auth login'))).toBe(true)
  expect(turnOutcome(items)).toBe('failure')
})

it('preserves the upstream HTTP 403 diagnostic when api_retry(403) precedes the assistant notice', () => {
  const { items, send } = claudeChat()
  send(retry(403, 1))
  send(authAssistant('a-403-retry', UPSTREAM_403))
  send(interrupted)
  expect(failureKinds(items)).toEqual(['providerResponseFailed'])
  expect(failureDetails(items)[0]).toBe(UPSTREAM_403)
  expect(turnOutcome(items)).toBe('failure')
})

it('reclassifies unstatused authentication_failed from numeric api_error_status 403 only on error results', () => {
  const errChat = claudeChat()
  errChat.send(authAssistant('a-unstatused', 'Failed to authenticate.'))
  errChat.send(errResult(403, 'Upstream gateway rejected the request'))
  expect(failureKinds(errChat.items)).toEqual(['providerResponseFailed'])
  expect(failureDetails(errChat.items)[0]).toBe('Upstream gateway rejected the request')

  const okChat = claudeChat()
  okChat.send(authAssistant('a-unstatused-ok', 'Not logged in · Please run /login'))
  okChat.send(errResult(null, 'Handled API Error: 403 cleanly', { is_error: false }))
  expect(failureKinds(okChat.items)).toEqual(['notSignedIn'])
})

it('spares external-auth 401 retries and classifies gateway/upstream-api_error 401s as providerResponseFailed while keeping first-party auth errors as notSignedIn', () => {
  expect(claudeAuthRetryStatus(retry(401, 3), { externalAuth: true })).toBeNull()
  expect(claudeAuthRetryStatus(retry(403, 1), { externalAuth: true })).toBe(403)

  const gw = claudeChat({ externalAuth: () => true })
  gw.send(retry(401, 1))
  gw.send(retry(401, 2))
  gw.send(retry(401, 3))
  gw.send(authAssistant('a-gw-401', UPSTREAM_401_API_ERROR, { api_error_status: 401 }))
  gw.send(errResult(401, UPSTREAM_401_API_ERROR))
  expect(failureKinds(gw.items)).toEqual(['providerResponseFailed'])
  expect(failureDetails(gw.items)[0]).toBe(UPSTREAM_401_API_ERROR)
  expect(turnOutcome(gw.items)).toBe('failure')

  const invalidKey =
    '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}'
  const gwKey = claudeChat({ externalAuth: () => true })
  gwKey.send(authAssistant('a-gw-key', 'Failed to authenticate.', { api_error_status: 401 }))
  gwKey.send(errResult(401, invalidKey))
  expect(failureKinds(gwKey.items)).toEqual(['providerResponseFailed'])
  expect(failureDetails(gwKey.items)[0]).toBe(invalidKey)

  const gwLocal = claudeChat({ externalAuth: () => true })
  gwLocal.send(authAssistant('a-local-nologin', 'Not logged in · Please run /login'))
  expect(failureKinds(gwLocal.items)).toEqual(['notSignedIn'])

  const fpUpstream = claudeChat()
  fpUpstream.send(
    authAssistant('a-401-api-error', UPSTREAM_401_API_ERROR, { api_error_status: 401 })
  )
  expect(failureKinds(fpUpstream.items)).toEqual(['providerResponseFailed'])

  const expired =
    'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired."}}'
  const fpAuth = claudeChat()
  fpAuth.send(authAssistant('a-401-oauth', expired, { api_error_status: 401 }))
  expect(failureKinds(fpAuth.items)).toEqual(['notSignedIn'])
  expect(failureDetails(fpAuth.items)[0]).toBe(expired)

  for (const apiError of ['token_revoked', 'api_key_auth_disabled']) {
    const frame = authAssistant(`a-403-${apiError}`, 'Failed to authenticate. API Error: 403', {
      api_error: apiError,
      api_error_status: 403
    })
    const res403 = errResult(403, 'Failed to authenticate. API Error: 403')
    const revoked = claudeChat()
    revoked.send(frame)
    revoked.send(res403)
    expect(failureKinds(revoked.items)).toEqual(['notSignedIn'])
    const failures = new ClaudeAssistantFailures()
    const notice = failures.notice(frame)
    expect(failures.commandNotice(notice, res403)).toBe(notice)
  }
})

it('never leaks error_during_execution diagnostics or flips kind from errors[] when Orca interrupts an auth retry', () => {
  const { items, send } = claudeChat()
  send(retry(401, 3))
  send({
    ...interrupted,
    api_error_status: null,
    result: null,
    errors: [
      '[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null',
      'MCP server "docs" connection failed: 503 Service Unavailable'
    ]
  })
  expect(failureKinds(items)).toEqual(['notSignedIn'])
  expect(failureDetails(items)[0]).toBe('authentication_failed')
  expect(failureTexts(items)[0]).not.toContain('[ede_diagnostic]')
  expect(turnOutcome(items)).toBe('failure')
})
