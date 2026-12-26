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
const tool = (command: string) => ({ toolName: 'bash', toolArgs: { command } })

beforeEach(async () => {
  server = new AgentHookServer()
  await server.start({ env: 'production' })
  await hook('UserPromptSubmit', { prompt: 'make two files' })
  osc('working')
  await hook('PreToolUse', tool('touch a.txt'))
  await hook('PreToolUse', tool('touch b.txt'))
  await hook('Notification', {
    notification_type: 'permission_prompt',
    message: 'Run command: touch b.txt'
  })
  osc('blocked:kind=permission')
})

afterEach(() => server.stop())

// Captured from Copilot 1.0.129: the two land within 10 ms of each other, in either order.
it.each(['before', 'after'])(
  'still needs the user when the next queued approval opens %s the approved tool’s hook',
  async (order) => {
    osc('working')
    if (order === 'before') {
      osc('blocked:kind=permission')
    }
    await hook('PostToolUse', tool('touch a.txt'))
    if (order === 'after') {
      osc('blocked:kind=permission')
    }
    expect(['blocked', 'waiting']).toContain(row().state)
    expect(row().prompt).toBe('make two files')
    expect(row().toolInput).not.toBe('touch a.txt')

    osc('working')
    expect(row()).toMatchObject({ state: 'working', prompt: 'make two files' })
  }
)

it('settles as soon as Escape cancels the remaining approvals, which sends no hook', async () => {
  osc('working')
  osc('blocked:kind=permission')
  await hook('PostToolUse', tool('touch a.txt'))
  osc('working')
  osc('idle')
  expect(row()).toMatchObject({ state: 'done', prompt: 'make two files' })
})
