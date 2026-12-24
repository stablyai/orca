import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, ingestProgramStatusOsc, PANE, postHookEvent } from '../../server.test-fixtures'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { ParsedAgentStatusPayload } from '../../../../../../shared/agent-status/contracts/agent-status-types'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const START = Date.parse('2026-01-01T00:00:00Z')
let server: AgentHookServer

const row = () => server.getStatusSnapshotForPane(PANE)[0]!

async function hook(payload: Record<string, unknown>) {
  const body = buildBody({ session_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', ...payload })
  expect((await postHookEvent(server, body)).status).toBe(204)
}

function repaint(payload: Partial<ParsedAgentStatusPayload> = {}, origin?: 'process') {
  vi.advanceTimersByTime(1000)
  server.ingestTerminalStatus({
    paneKey: PANE,
    tabId: 'tab-1',
    worktreeId: 'wt-1',
    connectionId: null,
    ...(origin ? { origin } : {}),
    payload: { state: 'working', prompt: '', agentType: 'claude', ...payload }
  })
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  server = new AgentHookServer()
  await server.start({ env: 'production' })
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'watch ci' })
  await hook({
    hook_event_name: 'Stop',
    background_tasks: [{ id: 'w', type: 'shell', status: 'running', command: 'gh run watch 2' }]
  })
  expect(row()).toMatchObject({ state: 'working', passiveWaitReason: 'ci' })
})

afterEach(() => {
  server.stop()
  vi.useRealTimers()
})

it('keeps the wait reason while terminal bytes only repaint the held row', () => {
  repaint()
  repaint({ agentType: undefined })
  expect(row()).toMatchObject({
    state: 'working',
    passiveWaitReason: 'ci',
    mainAgent: { state: 'done' },
    observation: { origin: 'osc' }
  })
})

it.each<[string, Partial<ParsedAgentStatusPayload>, 'process'?]>([
  ['a question', { state: 'waiting' }],
  ['the end of the work', { state: 'done' }],
  ['a new prompt', { prompt: 'something else' }],
  ['a tool call', { toolName: 'Bash' }],
  ['a new run', {}, 'process']
])('drops the wait reason on %s and does not bring it back', (_change, payload, origin) => {
  repaint(payload, origin)
  expect(row().passiveWaitReason).toBeUndefined()
  repaint()
  expect(row().passiveWaitReason).toBeUndefined()
})

it('drops the wait reason once another agent takes the pane', () => {
  vi.advanceTimersByTime(AGENT_STATUS_STALE_AFTER_MS)
  repaint({ agentType: 'codex' })
  expect(row()).toMatchObject({ state: 'working', agentType: 'codex' })
  expect(row().passiveWaitReason).toBeUndefined()
})

// Claude reports a new turn over OSC 7501 before its UserPromptSubmit hook lands; the hook row stays the owner.
it('drops the wait reason when the program starts a turn ahead of its hook', async () => {
  const program = (state: string) => {
    vi.advanceTimersByTime(1000)
    ingestProgramStatusOsc(server, `\x1b]7501;state=${state}:app=claude-code\x1b\\`)
  }
  program('idle')
  expect(row()).toMatchObject({ state: 'working', passiveWaitReason: 'ci' })
  const heldAt = row().receivedAt
  program('working')
  expect(row()).toMatchObject({
    state: 'working',
    receivedAt: heldAt,
    observation: { origin: 'hook' }
  })
  expect(row().passiveWaitReason).toBeUndefined()
  repaint()
  expect(row().passiveWaitReason).toBeUndefined()
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'next' })
  expect(row()).toMatchObject({ state: 'working', mainAgent: { state: 'working' } })
  expect(row().passiveWaitReason).toBeUndefined()
})
