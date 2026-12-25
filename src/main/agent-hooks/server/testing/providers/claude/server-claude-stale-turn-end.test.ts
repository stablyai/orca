import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const SESSION_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SESSION_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const PROMPT_1 = '11111111-1111-4111-8111-111111111111'
const PROMPT_2 = '22222222-2222-4222-8222-222222222222'
const PROMPT_3 = '33333333-3333-4333-8333-333333333333'
let server: AgentHookServer

async function hook(sessionId: string, payload: Record<string, unknown>) {
  const body = buildBody({ session_id: sessionId, ...payload })
  expect((await postHookEvent(server, body)).status).toBe(204)
}

const row = () => server.getStatusSnapshotForPane(PANE)[0]!

beforeEach(async () => {
  server = new AgentHookServer()
  await server.start({ env: 'production' })
})

afterEach(() => server.stop())

it('keeps the current Claude turn working when a superseded turn or retired session StopFailure lands late', async () => {
  await hook(SESSION_1, {
    hook_event_name: 'UserPromptSubmit',
    prompt: 'first',
    prompt_id: PROMPT_1
  })
  await hook(SESSION_1, {
    hook_event_name: 'UserPromptSubmit',
    prompt: 'second',
    prompt_id: PROMPT_2
  })
  await hook(SESSION_1, {
    hook_event_name: 'StopFailure',
    error: 'invalid_request',
    prompt_id: PROMPT_1
  })
  expect(row()).toMatchObject({ state: 'working', prompt: 'second' })

  await hook(SESSION_2, { hook_event_name: 'SessionStart', source: 'clear' })
  await hook(SESSION_2, {
    hook_event_name: 'UserPromptSubmit',
    prompt: 'third',
    prompt_id: PROMPT_3
  })
  await hook(SESSION_1, {
    hook_event_name: 'StopFailure',
    error: 'invalid_request',
    prompt_id: PROMPT_2
  })
  expect(row()).toMatchObject({
    state: 'working',
    prompt: 'third',
    providerSession: { id: SESSION_2 }
  })

  await hook(SESSION_2, { hook_event_name: 'Stop', prompt_id: PROMPT_3 })
  expect(row()).toMatchObject({ state: 'done', providerSession: { id: SESSION_2 } })
})

// Claude runs Orca's Post* hooks without waiting, so each can land after its turn or session ended.
it('never lets a late Claude tool result reopen a turn or replace a newer turn, wait or session', async () => {
  const call = (id: string) => ({
    tool_name: 'Bash',
    tool_input: { command: id },
    tool_use_id: id
  })
  const lateResults = async (sessionId: string, promptId: string, id: string) => {
    await hook(sessionId, { hook_event_name: 'PostToolUse', prompt_id: promptId, ...call(id) })
    await hook(sessionId, {
      hook_event_name: 'PostToolUseFailure',
      prompt_id: promptId,
      ...call(id)
    })
    await hook(sessionId, {
      hook_event_name: 'PostToolBatch',
      prompt_id: promptId,
      tool_calls: [{ tool_use_id: id }]
    })
  }

  await hook(SESSION_1, {
    hook_event_name: 'UserPromptSubmit',
    prompt: 'first',
    prompt_id: PROMPT_1
  })
  await hook(SESSION_1, { hook_event_name: 'PreToolUse', prompt_id: PROMPT_1, ...call('a') })
  await hook(SESSION_1, { hook_event_name: 'Stop', prompt_id: PROMPT_1 })
  await lateResults(SESSION_1, PROMPT_1, 'a')
  expect(row()).toMatchObject({ state: 'done', prompt: 'first' })

  // A stop hook can continue the turn, and then its results count again.
  await hook(SESSION_1, { hook_event_name: 'PreToolUse', prompt_id: PROMPT_1, ...call('b') })
  await hook(SESSION_1, { hook_event_name: 'PostToolUse', prompt_id: PROMPT_1, ...call('b') })
  expect(row()).toMatchObject({ state: 'working', prompt: 'first' })
  await hook(SESSION_1, { hook_event_name: 'Stop', prompt_id: PROMPT_1 })

  await hook(SESSION_1, {
    hook_event_name: 'UserPromptSubmit',
    prompt: 'second',
    prompt_id: PROMPT_2
  })
  await hook(SESSION_1, { hook_event_name: 'PreToolUse', prompt_id: PROMPT_2, ...call('c') })
  await hook(SESSION_1, { hook_event_name: 'PreToolUse', prompt_id: PROMPT_2, ...call('d') })
  const { tool_use_id: _unnamed, ...request } = call('d')
  await hook(SESSION_1, { hook_event_name: 'PermissionRequest', prompt_id: PROMPT_2, ...request })
  await lateResults(SESSION_1, PROMPT_1, 'b')
  await lateResults(SESSION_1, PROMPT_2, 'c')
  expect(row()).toMatchObject({ state: 'waiting', mainAgent: { state: 'waiting' } })
  const { receivedAt, stateStartedAt, prompt, agentType } = row()
  // The listener still knows which call the person's Yes answers.
  expect(
    server.inferQuestionAnswered({
      paneKey: PANE,
      baselineUpdatedAt: receivedAt,
      baselineStateStartedAt: stateStartedAt,
      baselinePrompt: prompt,
      baselineAgentType: agentType,
      claudePermissionApproval: true
    })
  ).toBe(true)
  await hook(SESSION_1, { hook_event_name: 'Stop', prompt_id: PROMPT_2 })

  await hook(SESSION_2, { hook_event_name: 'SessionStart', source: 'clear' })
  await lateResults(SESSION_1, PROMPT_2, 'd')
  await hook(SESSION_2, {
    hook_event_name: 'UserPromptSubmit',
    prompt: 'third',
    prompt_id: PROMPT_3
  })
  await lateResults(SESSION_1, PROMPT_2, 'd')
  await hook(SESSION_2, { hook_event_name: 'Stop', prompt_id: PROMPT_3 })
  expect(row()).toMatchObject({
    state: 'done',
    prompt: 'third',
    providerSession: { id: SESSION_2 }
  })
})
