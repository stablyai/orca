import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { readAgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import {
  isClaudeAccountOnHoldDetail,
  isClaudeAccountOnHoldText
} from '#shared/program-status/claude-refused-report'
import { ClaudeAssistantFailures } from './claude-assistant-failures'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'

const SESSION = 'claude-session-1'

function claudeChat(
  options?: Pick<Parameters<typeof createClaudeJournalTranslator>[0], 'externalAuth' | 'cliOwner'>
) {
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
    ...options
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

const UPSTREAM_403 =
  'Failed to authenticate. API Error: 403 ChatGPT: a web page, not an API reply: “Unable to load site Please try again later…” (HTTP 403)'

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

it("records Claude's refusal of an account without a plan once, in Claude's words", () => {
  // As Claude Code 2.1.358 reports it, for a turn that never reached a model.
  const refused = {
    api_error_status: 403,
    api_error_code: 'oauth_not_allowed_for_organization',
    api_error_type: 'permission_error',
    api_error_origin: 'first_party'
  }
  const text =
    "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly)"
  const facts = (externalAuth: boolean, shown = text) => {
    const { items, send } = claudeChat({ externalAuth: () => externalAuth })
    send(authAssistant('a-plan', shown, { error: 'oauth_org_not_allowed', ...refused }))
    send(errResult(403, text, { terminal_reason: 'api_error', ...refused }))
    expect(turnOutcome(items)).toBe('failure')
    expect(failureTexts(items)).toEqual([expect.stringContaining(text)])
    return items.flatMap(({ body }) =>
      body.kind === 'status' ? [readAgentSessionFailureFact(body.failure)?.noSubscription] : []
    )
  }
  expect(facts(false)).toEqual([true])
  expect(facts(false, 'Failed to authenticate.')).toEqual([true])
  expect(facts(true)).toEqual([undefined])
})

const HOLD_SENTENCE =
  "Your account is on hold and can't use Claude Code. View details or appeal: https://claude.ai/restricted"
const HOLD_REF = 'TS-12345678-1234-4123-8123-123456789abc'
const HOLD_WITH_REF = `${HOLD_SENTENCE} (Reference: ${HOLD_REF})`
const HOLD_WITH_LINK_REF = `${HOLD_SENTENCE}?ref=${HOLD_REF} (Reference: ${HOLD_REF})`

const statusFailures = (items: AgentJournalRenderItem[]) =>
  items.flatMap(({ body }) =>
    body.kind === 'status' && body.tone === 'error'
      ? [{ text: body.text, fact: readAgentSessionFailureFact(body.failure) }]
      : []
  )

it('marks typed and untyped API-error holds once, ignoring prose, child frames, gateways and 403s', () => {
  const run = (
    frame: Record<string, unknown>,
    { externalAuth = false, result }: { externalAuth?: boolean; result?: string } = {}
  ) => {
    const { items, send } = claudeChat({ externalAuth: () => externalAuth })
    send(frame)
    if (result !== undefined) {
      send(errResult(403, result, { terminal_reason: 'api_error' }))
    }
    return statusFailures(items)
  }
  const typed = run(authAssistant('a-hold', HOLD_WITH_REF, { error: 'account_on_hold' }), {
    result: HOLD_WITH_REF
  })
  expect(typed).toHaveLength(1)
  expect(typed[0].fact).toMatchObject({ kind: 'providerResponseFailed', noSubscription: true })
  expect(typed[0].text).toContain(HOLD_WITH_REF)

  const missingDetail = run(authAssistant('a-hold-empty', '', { error: 'account_on_hold' }))
  expect(missingDetail).toHaveLength(1)
  expect(missingDetail[0].fact).toMatchObject({
    kind: 'providerResponseFailed',
    noSubscription: true,
    detail: { text: HOLD_SENTENCE }
  })

  const untypedApi = run({
    ...authAssistant('a-hold-untyped', HOLD_WITH_REF),
    error: undefined
  })
  expect(untypedApi).toHaveLength(1)
  expect(untypedApi[0].fact).toMatchObject({ kind: 'providerResponseFailed', noSubscription: true })

  // Negatives: external auth/gateway, child frame, quoted prose without API error marker, generic 403.
  expect(
    run(authAssistant('a-ext', HOLD_WITH_REF, { error: 'account_on_hold' }), { externalAuth: true })
  ).toEqual([])
  expect(
    run(
      authAssistant('a-child', HOLD_WITH_REF, {
        error: 'account_on_hold',
        parent_tool_use_id: 'toolu_child'
      })
    )
  ).toEqual([])
  expect(
    run({
      type: 'assistant',
      uuid: 'a-prose',
      message: {
        id: 'msg_prose',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [{ type: 'text', text: HOLD_SENTENCE }]
      }
    })
  ).toEqual([])
  const generic403 = run(
    authAssistant('a-403', 'API Error: 403 Forbidden', { api_error_status: 403 })
  )
  expect(generic403[0]?.fact?.noSubscription).toBeUndefined()
})

it('marks result-only holds and upgrades generic auth rows in place, ignoring non-hold results', () => {
  const resultOnly = claudeChat()
  resultOnly.send(errResult(403, HOLD_WITH_REF, { terminal_reason: 'api_error' }))
  expect(turnOutcome(resultOnly.items)).toBe('failure')
  expect(statusFailures(resultOnly.items)).toEqual([
    expect.objectContaining({
      text: expect.stringContaining(HOLD_WITH_REF),
      fact: expect.objectContaining({ kind: 'providerResponseFailed', noSubscription: true })
    })
  ])

  const upgraded = claudeChat()
  upgraded.send(authAssistant('a-generic', 'Failed to authenticate.', { api_error_status: 403 }))
  upgraded.send(errResult(403, HOLD_WITH_REF, { terminal_reason: 'api_error' }))
  expect(statusFailures(upgraded.items)).toHaveLength(1)
  expect(statusFailures(upgraded.items)[0]?.fact).toMatchObject({
    kind: 'providerResponseFailed',
    noSubscription: true,
    detail: { text: HOLD_WITH_REF }
  })

  for (const frame of [
    errResult(403, `Quoted: ${HOLD_SENTENCE}`, { terminal_reason: 'api_error' }),
    errResult(403, UPSTREAM_403, { terminal_reason: 'api_error' }),
    errResult(403, 'API Error: 403 Forbidden', { terminal_reason: 'api_error' }),
    { ...interrupted, result: HOLD_SENTENCE }
  ]) {
    const neg = claudeChat()
    neg.send(frame)
    expect(statusFailures(neg.items).some((row) => row.fact?.noSubscription)).toBe(false)
  }
})

it('marks a retried 403 account_on_hold without marking generic 403 or external-auth retries', () => {
  const run = (error: string, externalAuth = false) => {
    const { items, send } = claudeChat({ externalAuth: () => externalAuth })
    send({ ...retry(403, 1), error })
    send(interrupted)
    return statusFailures(items)
  }
  const held = run('account_on_hold')
  expect(held).toHaveLength(1)
  expect(held[0].fact).toMatchObject({
    kind: 'providerResponseFailed',
    noSubscription: true,
    detail: { text: HOLD_SENTENCE }
  })
  expect(run('authentication_failed')[0]?.fact?.noSubscription).toBeUndefined()
  expect(run('account_on_hold', true)[0]?.fact?.noSubscription).toBeUndefined()
})

it('finding 1a: upgrades a same-turn generic 403 retry to account_on_hold with one hold row', () => {
  const { items, send } = claudeChat()
  send(retry(403, 1))
  send({ ...retry(403, 2), error: 'account_on_hold' })
  send(interrupted)
  expect(turnOutcome(items)).toBe('failure')
  expect(statusFailures(items)).toEqual([
    expect.objectContaining({
      fact: expect.objectContaining({
        kind: 'providerResponseFailed',
        noSubscription: true,
        detail: { text: HOLD_SENTENCE, audience: 'person' }
      })
    })
  ])
})

it('finding 1b: writes one hold row after a hold retry, typed hold assistant and matching error result', () => {
  const { items, send } = claudeChat()
  send({ ...retry(403, 1), error: 'account_on_hold' })
  send(authAssistant('a-hold-1b', HOLD_WITH_REF, { error: 'account_on_hold' }))
  send(errResult(403, HOLD_WITH_REF, { terminal_reason: 'api_error' }))
  expect(statusFailures(items)).toHaveLength(1)
  expect(statusFailures(items)[0]?.fact).toMatchObject({
    kind: 'providerResponseFailed',
    noSubscription: true,
    detail: { text: HOLD_WITH_REF }
  })
})

it('finding 1c: writes only the hold row after a third-attempt 401 retry, typed hold assistant and interrupted result', () => {
  const { items, send } = claudeChat()
  send(retry(401, 3))
  send(authAssistant('a-hold-1c', HOLD_WITH_REF, { error: 'account_on_hold' }))
  send(interrupted)
  expect(turnOutcome(items)).toBe('failure')
  expect(statusFailures(items)).toHaveLength(1)
  expect(statusFailures(items)[0]?.fact).toMatchObject({
    kind: 'providerResponseFailed',
    noSubscription: true,
    detail: { text: HOLD_WITH_REF }
  })
})

it('batch-check 1: keeps a pending hold retry when a root model_not_found notice precedes aborted_streaming', () => {
  const { items, send } = claudeChat()
  send({ ...retry(403, 1), error: 'account_on_hold' })
  send(authAssistant('a-model', 'Model not found.', { error: 'model_not_found' }))
  send(interrupted)
  expect(turnOutcome(items)).toBe('failure')
  expect(statusFailures(items)).toEqual([
    expect.objectContaining({ fact: expect.objectContaining({ kind: 'modelUnavailable' }) }),
    expect.objectContaining({
      fact: expect.objectContaining({
        kind: 'providerResponseFailed',
        noSubscription: true,
        detail: { text: HOLD_SENTENCE, audience: 'person' }
      })
    })
  ])
})

it('batch-check 2: ends a pending hold retry as a hold when oauth_org_not_allowed arrives before aborted_streaming', () => {
  const { items, send } = claudeChat()
  send({ ...retry(403, 1), error: 'account_on_hold' })
  send(
    authAssistant('a-plan-after-hold', "Claude Code can't use your Claude subscription.", {
      error: 'oauth_org_not_allowed'
    })
  )
  send(interrupted)
  expect(turnOutcome(items)).toBe('failure')
  const rows = statusFailures(items)
  expect(rows).toHaveLength(1)
  expect(rows[0]?.fact).toMatchObject({
    kind: 'providerResponseFailed',
    noSubscription: true,
    detail: { text: HOLD_SENTENCE }
  })
  expect(isClaudeAccountOnHoldDetail(rows[0]?.fact?.detail?.text)).toBe(true)
})

it('finding 2: stores the canonical hold sentence when a typed hold lacks the known opening', () => {
  const { items, send } = claudeChat()
  send(authAssistant('a-hold-403', 'API Error: 403 Forbidden', { error: 'account_on_hold' }))
  send(errResult(403, 'API Error: 403 Forbidden', { terminal_reason: 'api_error' }))
  const rows = statusFailures(items)
  expect(rows).toHaveLength(1)
  expect(rows[0]?.fact).toMatchObject({
    kind: 'providerResponseFailed',
    noSubscription: true,
    detail: { text: HOLD_SENTENCE }
  })
  expect(isClaudeAccountOnHoldDetail(rows[0]?.fact?.detail?.text)).toBe(true)
})

it('matches untyped hold wording with and without the link reference while rejecting quoted prose', () => {
  expect(isClaudeAccountOnHoldText(HOLD_WITH_LINK_REF)).toBe(true)
  expect(isClaudeAccountOnHoldText(HOLD_WITH_REF)).toBe(true)
  expect(isClaudeAccountOnHoldText(`Quoted: ${HOLD_WITH_LINK_REF}`)).toBe(false)
  expect(isClaudeAccountOnHoldText(`${HOLD_WITH_LINK_REF} extra`)).toBe(false)
})

it('upgrades a retry-then-result hold carrying the link reference', () => {
  const { items, send } = claudeChat()
  send(retry(403, 1))
  send(errResult(null, HOLD_WITH_LINK_REF, { terminal_reason: 'api_error' }))
  expect(turnOutcome(items)).toBe('failure')
  expect(statusFailures(items)).toEqual([
    expect.objectContaining({
      fact: expect.objectContaining({
        kind: 'providerResponseFailed',
        noSubscription: true,
        detail: { text: HOLD_WITH_LINK_REF, audience: 'person' }
      })
    })
  ])
})

it('finding 5: skips text extraction on ordinary first-party and child replies', () => {
  const failures = new ClaudeAssistantFailures()
  const countReads = (frame: Record<string, unknown>, text: string) => {
    let reads = 0
    const message: Record<string, unknown> = {
      role: 'assistant',
      model: 'claude-opus-5-5'
    }
    Object.defineProperty(message, 'content', {
      enumerable: true,
      get() {
        reads += 1
        return [{ type: 'text', text }]
      }
    })
    failures.notice({
      type: 'assistant',
      session_id: SESSION,
      parent_tool_use_id: null,
      ...frame,
      message
    })
    return reads
  }
  expect(countReads({}, 'ordinary reply')).toBe(0)
  expect(
    countReads({ parent_tool_use_id: 'toolu_child', is_api_error_message: true }, HOLD_SENTENCE)
  ).toBe(0)
  expect(countReads({ error: 'oauth_org_not_allowed' }, 'plan ended')).toBe(1)
  expect(countReads({ error: 'account_on_hold' }, HOLD_SENTENCE)).toBe(1)
  expect(countReads({ is_api_error_message: true }, HOLD_SENTENCE)).toBe(1)
})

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

it("never tells people to update Orca's own Claude, or for a refusal that is not about the version", () => {
  // As Claude Code 2.1.278 answered for a model that needs 2.1.280.
  const tooOld = {
    error: 'invalid_request',
    text: "API Error: 400 Claude Code 2.1.278 does not support this model; version 2.1.280 or newer is required. Run 'claude update', or update the Claude desktop app, then try again."
  }
  // As 2.1.250 answered: the same words under another label.
  const olderClaude = {
    error: 'unknown',
    text: tooOld.text.replace('2.1.278', '2.1.250')
  }
  const denied = {
    error: 'model_not_found',
    text: "There's an issue with the selected model (claude-opus-5-5). It may not exist or you may not have access to it."
  }
  const refusal = (
    owner: 'own' | 'orca' | 'unknown',
    { text, ...entry }: { error?: string; api_error_status?: number; text: string },
    model = '<synthetic>'
  ) => {
    const { items, send } = claudeChat({ cliOwner: () => owner })
    send({
      type: 'system',
      subtype: 'init',
      model: 'claude-opus-5-5[1m]',
      claude_code_version: '2.1.278'
    })
    send({
      type: 'assistant',
      uuid: 'refused',
      ...(entry.error ? { ...entry, is_api_error_message: true } : {}),
      message: { role: 'assistant', model, content: [{ type: 'text', text }] }
    })
    return items.map((item) => item.body).filter((body) => body.kind === 'status')
  }
  expect(refusal('own', tooOld)).toEqual([
    {
      kind: 'status',
      tone: 'error',
      text: 'Opus 5.5 requires Claude Code 2.1.280 or later.',
      failure: {
        kind: 'modelUnavailable',
        cliTooOld: { model: 'Opus 5.5', agent: 'claude', minVersion: '2.1.280' }
      }
    }
  ])
  expect(refusal('own', olderClaude)).toEqual(refusal('own', tooOld))
  for (const owner of ['orca', 'unknown'] as const) {
    expect(refusal(owner, tooOld)).toEqual([
      {
        kind: 'status',
        tone: 'error',
        text: "Claude couldn't use Opus 5.5. Pick another model and send again.",
        failure: { kind: 'modelUnavailable', cliTooOld: { model: 'Opus 5.5' } }
      }
    ])
  }
  expect(JSON.stringify(refusal('own', denied))).not.toContain('cliTooOld')
  for (const error of ['invalid_request', 'unknown']) {
    const quoted = { error, text: `Earlier answer: ${tooOld.text}` }
    expect(JSON.stringify(refusal('own', quoted))).not.toContain('cliTooOld')
  }
  // A 403 is a sign-in answer, whatever its words and label.
  for (const error of ['authentication_failed', 'unknown']) {
    const forbidden = { error, api_error_status: 403, text: tooOld.text }
    expect(JSON.stringify(refusal('own', forbidden))).not.toContain('cliTooOld')
  }
  // The model's own reply can start with the same words.
  expect(refusal('own', { text: tooOld.text }, 'claude-opus-5-5')).toEqual([])
})
