import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, ingestProgramStatusOsc, PANE, postHookEvent } from '../../server.test-fixtures'
import { isAgentStatusFresh } from '../../../../../../shared/agent-status/contracts/agent-status-freshness'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const START = Date.parse('2026-01-01T00:00:00Z')
const MINUTE = 60_000
let server: AgentHookServer

async function hook(payload: Record<string, unknown>) {
  const body = buildBody({ session_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', ...payload })
  expect((await postHookEvent(server, body)).status).toBe(204)
}

const row = () => server.getStatusSnapshotForPane(PANE)[0]!

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  server = new AgentHookServer()
  await server.start({ env: 'production' })
})

afterEach(() => {
  server.stop()
  vi.useRealTimers()
})

async function askQuestion() {
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'set up the db' })
  await hook({
    hook_event_name: 'PreToolUse',
    tool_name: 'AskUserQuestion',
    tool_input: { questions: [{ question: 'Which DB?', options: [{ label: 'pg' }] }] }
  })
  return ingestProgramStatusOsc(
    server,
    '\x1b]7501;state=blocked:kind=question:app=claude-code\x1b\\'
  )
}

// Claude sends no hook while AskUserQuestion is open; its OSC 7501 lease is the only sign it still waits.
it('keeps an unanswered AskUserQuestion fresh while Claude still reports it blocked', async () => {
  const blocked = await askQuestion()
  const asked = row()

  for (const minute of [10, 20, 30, 40]) {
    vi.setSystemTime(START + minute * MINUTE)
    server.ingestTerminalStatus({ ...blocked, renewsProgramStatusLease: true })
  }

  const current = row()
  expect(current).toMatchObject({
    state: 'waiting',
    toolName: 'AskUserQuestion',
    interactivePrompt: asked.interactivePrompt,
    receivedAt: asked.receivedAt,
    stateStartedAt: asked.stateStartedAt,
    observation: { origin: 'hook', kind: 'snapshot' }
  })
  expect(
    isAgentStatusFresh(
      { updatedAt: current.receivedAt, evidenceObservedAt: current.evidenceObservedAt },
      START + 45 * MINUTE
    )
  ).toBe(true)
})

// The answer gate must read the renewed evidence clock, not the last hook's receivedAt.
it('accepts an answer to a renewed question past the hook staleness window', async () => {
  const blocked = await askQuestion()
  vi.setSystemTime(START + 40 * MINUTE)
  server.ingestTerminalStatus({ ...blocked, renewsProgramStatusLease: true })
  vi.setSystemTime(START + 45 * MINUTE)
  const current = row()

  expect(
    server.inferQuestionAnswered({
      paneKey: PANE,
      baselineUpdatedAt: current.receivedAt,
      baselineStateStartedAt: current.stateStartedAt,
      baselinePrompt: current.prompt,
      baselineAgentType: current.agentType
    })
  ).toBe(true)
  expect(row().state).toBe('working')
})

// A dismissed question sends no hook; a renewal must not count as hook evidence that delays the program's end.
it('lets a program idle settle a renewed question at once', async () => {
  const blocked = await askQuestion()
  vi.setSystemTime(START + 10 * MINUTE)
  server.ingestTerminalStatus({ ...blocked, renewsProgramStatusLease: true })
  vi.setSystemTime(START + 10.5 * MINUTE)
  ingestProgramStatusOsc(server, '\x1b]7501;state=idle:app=claude-code\x1b\\')

  expect(row()).toMatchObject({ state: 'done', observation: { origin: 'osc' } })
})

it('leaves a hook-silent working row to decay', async () => {
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'migrate' })
  const working = ingestProgramStatusOsc(server, '\x1b]7501;state=working:app=claude-code\x1b\\')
  const before = row()
  vi.setSystemTime(START + 10 * MINUTE)
  server.ingestTerminalStatus({ ...working, renewsProgramStatusLease: true })

  expect(row()).toMatchObject({
    state: 'working',
    evidenceObservedAt: before.evidenceObservedAt,
    observation: before.observation
  })
})
