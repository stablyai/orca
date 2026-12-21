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

it('settles the new Claude session when the retired session SessionEnd lands late after clear', async () => {
  await hook(SESSION_1, {
    hook_event_name: 'UserPromptSubmit',
    prompt: 'first',
    prompt_id: PROMPT_1
  })
  await hook(SESSION_1, { hook_event_name: 'Stop', prompt_id: PROMPT_1 })
  await hook(SESSION_2, { hook_event_name: 'SessionStart', source: 'clear' })
  await hook(SESSION_2, {
    hook_event_name: 'UserPromptSubmit',
    prompt: 'second',
    prompt_id: PROMPT_2
  })
  await hook(SESSION_1, { hook_event_name: 'SessionEnd', reason: 'clear' })

  await hook(SESSION_2, { hook_event_name: 'Stop', prompt_id: PROMPT_2 })
  expect(row()).toMatchObject({ state: 'done', providerSession: { id: SESSION_2 } })
})
