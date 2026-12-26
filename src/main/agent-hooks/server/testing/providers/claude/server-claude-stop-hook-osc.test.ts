import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, ingestProgramStatusOsc, PANE, postHookEvent } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

let server: AgentHookServer
const row = () => server.getStatusSnapshotForPane(PANE)[0]!
const osc = (state: string): void =>
  void ingestProgramStatusOsc(server, `\x1b]7501;state=${state}:app=claude-code\x07`)
const hook = async (
  hookEventName: string,
  payload: Record<string, unknown> = {}
): Promise<void> => {
  const response = await postHookEvent(server, buildBody(payload, { hookEventName }))
  expect(response.status).toBe(204)
}

beforeEach(async () => {
  server = new AgentHookServer()
  await server.start({ env: 'production' })
  await hook('UserPromptSubmit', { prompt: 'lead work' })
})

afterEach(() => server.stop())

it('stays working when Stop lands while the program still reports working, then settles on done', async () => {
  osc('working')
  await hook('Stop')
  // Claude Code runs user Stop hooks after its own Stop fires, and a hook can still block the turn.
  expect(row()).toMatchObject({ state: 'working', prompt: 'lead work' })
  osc('done')
  expect(row()).toMatchObject({ state: 'done', prompt: 'lead work' })
})

it('settles done on Stop once the program has reported idle', async () => {
  osc('idle')
  await hook('Stop')
  expect(row().state).toBe('done')
})

it('ends the turn on Stop with no program facet at all', async () => {
  await hook('Stop')
  expect(row().state).toBe('done')
})
