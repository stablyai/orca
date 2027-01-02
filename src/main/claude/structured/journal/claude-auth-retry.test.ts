import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import {
  CLAUDE_EFFORT_FLAG,
  createClaudeCliFlagSupport
} from '../../cli-capabilities/claude-cli-flag-support'
import { notifyAgentCliUpdateFinished } from '../../../agent-cli-update/agent-cli-update-events'
import { createNewerClaudeCheck } from '../../cli-capabilities/claude-newer-cli'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { readAgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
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
  return { items, send, journal }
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
  const live = claudeChat({ cliOwner: () => 'own' })
  live.send({
    type: 'system',
    subtype: 'init',
    model: 'claude-sonnet-5-6',
    claude_code_version: '2.1.278'
  })
  const switchError =
    'API error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"Claude Code 2.1.278 does not support this model; version 2.1.280 or newer is required."}}'
  const failure = {
    kind: 'modelUnavailable',
    cliTooOld: { model: 'Opus 5.5', agent: 'claude', minVersion: '2.1.280', cliVersion: '2.1.278' }
  }
  expect(live.journal.refusedModel(switchError, 'claude-opus-5-5[1m]')).toEqual(failure)
  expect(refusal('own', tooOld)).toEqual([
    {
      kind: 'status',
      tone: 'error',
      text: 'Opus 5.5 requires Claude Code 2.1.280 or later.',
      failure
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

it('replaces a Claude that refused a model only for a newer one, and once when that is unreadable', async () => {
  let installed: string | null = '2.1.270'
  let now = 0
  const probe = vi.fn(async () => installed)
  const cliFlags = createClaudeCliFlagSupport({
    probe,
    keyOf: async (command) => command,
    budgetMs: 1_000,
    now: () => now
  })
  const command = '/nowhere/claude'
  const newer = createNewerClaudeCheck({
    resolveCommand: () => ({ command, prefixArgs: [] }),
    cliFlags
  })
  const chat = { sessionId: 'chat', cwd: tmpdir() }
  const asks = (generation: string, version: string | null) =>
    newer.check({ ...chat, generation, version })

  expect(await asks('first', '2.1.270')).toBe(false)
  expect(await asks('first', '2.1.271')).toBe(false)
  expect(probe).toHaveBeenCalledTimes(1)
  installed = '2.1.300'
  now += 60_000
  expect(await asks('first', '2.1.270')).toBe(true)
  expect(await asks('second', '2.1.300')).toBe(false)

  expect(await asks('second', null)).toBe('unknown')
  expect(await asks('second', null)).toBe('unknown')
  expect(await asks('third', 'dev')).toBe(false)

  // An update can leave the script in front of Claude as it was, even while its version is read.
  const read = Promise.withResolvers<string | null>()
  now += 60_000
  probe.mockReturnValueOnce(read.promise)
  const reading = asks('third', '2.1.300')
  await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(3))
  installed = '2.1.332'
  now += 1
  notifyAgentCliUpdateFinished('claude')
  read.resolve('2.1.300')
  expect(await reading).toBe(true)
  installed = '2.1.340'
  now += 1
  notifyAgentCliUpdateFinished('claude')
  expect(await asks('fourth', '2.1.332')).toBe(true)

  // A failed read after an update is unreadable, not the version from before it.
  expect(await asks('fifth', '2.1.340')).toBe(false)
  installed = null
  now += 1
  notifyAgentCliUpdateFinished('claude')
  expect(await asks('fifth', '2.1.340')).toBe('unknown')
  expect(await asks('sixth', '2.1.340')).toBe(false)
  const launch = { command, prefixArgs: [], cwd: chat.cwd, env: {} }
  expect(await cliFlags.check(CLAUDE_EFFORT_FLAG, launch)).toBe('supported')
  newer.dispose()
})

it('never answers with an expired version while a slow read runs', async () => {
  let now = 0
  const slow = Promise.withResolvers<string | null>()
  const probe = vi.fn(async (): Promise<string | null> => '2.1.270')
  const cliFlags = createClaudeCliFlagSupport({
    probe,
    keyOf: async (command) => command,
    budgetMs: 10,
    now: () => now
  })
  const launch = { command: '/nowhere/claude', cwd: tmpdir(), env: {} }
  expect(await cliFlags.installed(launch)).toMatchObject({ version: '2.1.270' })
  now += 10_001
  probe.mockReturnValue(slow.promise)
  expect(await cliFlags.installed(launch)).toMatchObject({ version: null })
  slow.resolve('2.1.300')
  await vi.waitFor(async () =>
    expect(await cliFlags.installed(launch)).toMatchObject({ version: '2.1.300' })
  )
  expect(probe).toHaveBeenCalledTimes(2)
})

it.each(['command', 'key', 'probe'])(
  'bounds failed cwd lookups after a %s failure until expiry or update',
  async (failure) => {
    let now = 100
    using _clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const resolveCommand = vi.fn(() => {
      if (failure === 'command') {
        throw new Error('unreadable')
      }
      return { command: '/nowhere/claude', prefixArgs: [] }
    })
    const keyOf = vi.fn(async () => (failure === 'key' ? null : 'binary'))
    const probe = vi.fn(async () => null)
    const newer = createNewerClaudeCheck({
      resolveCommand,
      cliFlags: createClaudeCliFlagSupport({ probe, keyOf, budgetMs: 1000, now: () => now })
    })
    const ask = () =>
      newer.check({ sessionId: SESSION, cwd: tmpdir(), generation: 'one', version: '2.1.278' })
    try {
      expect(await ask()).toBe('unknown')
      now += 9_999
      expect(await ask()).toBe('unknown')
      expect(resolveCommand).toHaveBeenCalledTimes(1)
      expect(keyOf).toHaveBeenCalledTimes(failure === 'command' ? 0 : 1)
      now += 1
      await ask()
      expect(resolveCommand).toHaveBeenCalledTimes(2)
      notifyAgentCliUpdateFinished('claude')
      await ask()
      expect(resolveCommand).toHaveBeenCalledTimes(3)
      expect(keyOf).toHaveBeenCalledTimes(failure === 'command' ? 0 : 3)
      expect(probe).toHaveBeenCalledTimes(failure === 'probe' ? 2 : 0)
    } finally {
      newer.dispose()
    }
  }
)
