import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

let server: AgentHookServer

beforeEach(async () => {
  server = new AgentHookServer()
  await server.start({ env: 'production' })
})

afterEach(() => {
  server.stop()
})

it('revives a retired pane on an explicit opencode2 MessagePart user prompt', async () => {
  const startRes = await postHookEvent(
    server,
    buildBody({ hook_event_name: 'SessionStart', sessionID: 'ses-1' }),
    '/hook/opencode2'
  )
  expect(startRes.status).toBe(204)
  expect(
    server.getStatusSnapshot().map((row) => ({
      paneKey: row.paneKey,
      agentType: row.agentType,
      state: row.state
    }))
  ).toEqual([{ paneKey: PANE, agentType: 'opencode2', state: 'done' }])

  server.retirePaneAuthority(PANE)
  expect(server.getStatusSnapshot()).toEqual([])

  // Assistant MessagePart has no explicit user prompt and must stay suppressed while retired.
  const assistantRes = await postHookEvent(
    server,
    buildBody({
      hook_event_name: 'MessagePart',
      role: 'assistant',
      text: 'stale reply',
      messageID: 'msg-0',
      sessionID: 'ses-1'
    }),
    '/hook/opencode2'
  )
  expect(assistantRes.status).toBe(204)
  expect(server.getStatusSnapshot()).toEqual([])

  // Mid-session or resumed opencode2 user prompt revives the retired pane without SessionStart.
  const userRes = await postHookEvent(
    server,
    buildBody({
      hook_event_name: 'MessagePart',
      role: 'user',
      text: 'fix the failing test',
      messageID: 'msg-1',
      sessionID: 'ses-1'
    }),
    '/hook/opencode2'
  )
  expect(userRes.status).toBe(204)
  expect(
    server.getStatusSnapshot().map((row) => ({
      paneKey: row.paneKey,
      agentType: row.agentType,
      state: row.state,
      prompt: row.prompt
    }))
  ).toEqual([
    { paneKey: PANE, agentType: 'opencode2', state: 'working', prompt: 'fix the failing test' }
  ])

  // Follow-up lifecycle events continue updating the revived pane.
  const idleRes = await postHookEvent(
    server,
    buildBody({ hook_event_name: 'SessionIdle', sessionID: 'ses-1' }),
    '/hook/opencode2'
  )
  expect(idleRes.status).toBe(204)
  expect(
    server.getStatusSnapshot().map((row) => ({
      paneKey: row.paneKey,
      agentType: row.agentType,
      state: row.state
    }))
  ).toEqual([{ paneKey: PANE, agentType: 'opencode2', state: 'done' }])
})
