import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, ingestProgramStatusOsc, PANE, postHookEvent } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

let server: AgentHookServer
const row = () => server.getStatusSnapshotForPane(PANE)[0]!
const osc = (state: string): void =>
  void ingestProgramStatusOsc(server, `\x1b]7501;state=${state}:app=copilot\x07`)
const hook = async (hookEventName: string, payload: Record<string, unknown>): Promise<void> => {
  const response = await postHookEvent(
    server,
    buildBody(payload, { hookEventName }),
    '/hook/copilot'
  )
  expect(response.status).toBe(204)
}
const child = { agentId: 'child-1', parentAgentId: 'lead' }

beforeEach(async () => {
  server = new AgentHookServer()
  await server.start({ env: 'production' })
  await hook('UserPromptSubmit', { prompt: 'lead work' })
})

afterEach(() => server.stop())

it('stays working when a subagent stops mid-turn, then settles a cancelled turn on idle', async () => {
  osc('working')
  await hook('Stop', child)
  expect(row()).toMatchObject({ state: 'working', prompt: 'lead work' })
  // Cancelling the lead sends no hook of its own.
  osc('idle')
  expect(row()).toMatchObject({ state: 'done', prompt: 'lead work' })
})

it('ends the turn on the lead’s own Stop even while the program still says working', async () => {
  osc('working')
  await hook('Stop', child)
  await hook('Stop', {})
  expect(row().state).toBe('done')
})

it('lets a subagent’s Stop settle the row when no program report can', async () => {
  await hook('Stop', child)
  expect(row().state).toBe('done')
})
