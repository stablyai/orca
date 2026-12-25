import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

function program(state: string) {
  vi.advanceTimersByTime(1000)
  ingestProgramStatusOsc(server, `\x1b]7501;state=${state}:app=claude-code\x1b\\`)
}

// Claude reports a new turn over OSC 7501 before its UserPromptSubmit hook lands; the hook row stays the owner.
it('drops the wait reason when the program starts a turn ahead of its hook', async () => {
  program('idle')
  expect(row()).toMatchObject({ state: 'working', passiveWaitReason: 'ci' })
  const heldAt = row().receivedAt
  program('working')
  expect(row()).toMatchObject({
    state: 'working',
    receivedAt: heldAt,
    observation: { origin: 'hook' }
  })
  // The pop-out tells this restatement from a repeated or older event by its evidence clock.
  expect(row().evidenceObservedAt).toBeGreaterThan(heldAt)
  expect(row().passiveWaitReason).toBeUndefined()
  repaint()
  expect(row().passiveWaitReason).toBeUndefined()
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'next' })
  expect(row()).toMatchObject({ state: 'working', mainAgent: { state: 'working' } })
  expect(row().passiveWaitReason).toBeUndefined()
})

const question = {
  agent_id: 'child',
  agent_type: 'general-purpose',
  tool_name: 'AskUserQuestion',
  tool_use_id: 'toolu_child',
  tool_input: { questions: [{ question: 'Which?', options: [{ label: 'a' }] }] }
}

async function childAsks() {
  vi.advanceTimersByTime(1000)
  await hook({ hook_event_name: 'PreToolUse', ...question })
  expect(row().state).toBe('waiting')
}

const answers: [string, () => Promise<void>][] = [
  [
    'an inferred answer',
    async () => {
      const asked = row()
      const accepted = server.inferQuestionAnswered({
        paneKey: PANE,
        baselineUpdatedAt: asked.receivedAt,
        baselineStateStartedAt: asked.stateStartedAt,
        baselinePrompt: asked.prompt,
        baselineAgentType: asked.agentType
      })
      expect(accepted).toBe(true)
    }
  ],
  ['a PostToolUse hook', () => hook({ hook_event_name: 'PostToolUse', ...question })]
]

describe.each(answers)("a child's question settled by %s", (_how, answer) => {
  it('restores a wait that no new turn ended', async () => {
    program('idle')
    await childAsks()
    await answer()
    expect(row()).toMatchObject({ state: 'working', passiveWaitReason: 'subagent' })
  })

  it.each<[string, () => void]>([
    ['the program', () => program('working')],
    ['a terminal prompt', () => repaint({ prompt: 'something else' })]
  ])('does not bring back a wait %s ended', async (_starter, startTurn) => {
    program('idle')
    startTurn()
    expect(row().passiveWaitReason).toBeUndefined()
    await childAsks()
    await answer()
    expect(row().state).toBe('working')
    expect(row().passiveWaitReason).toBeUndefined()
  })

  it('does not bring back a wait the program ended while the question was open', async () => {
    program('idle')
    await childAsks()
    program('working')
    await answer()
    expect(row().state).toBe('working')
    expect(row().passiveWaitReason).toBeUndefined()
  })
})

it("names the next turn's own wait even when its prompt hook was lost", async () => {
  program('idle')
  program('working')
  expect(row().passiveWaitReason).toBeUndefined()
  vi.advanceTimersByTime(1000)
  await hook({
    hook_event_name: 'Stop',
    background_tasks: [{ id: 's', type: 'shell', status: 'running', command: 'sleep 60' }]
  })
  expect(row()).toMatchObject({ state: 'working', passiveWaitReason: 'timer' })
  await childAsks()
  await hook({ hook_event_name: 'PostToolUse', ...question })
  expect(row()).toMatchObject({ state: 'working', passiveWaitReason: 'subagent' })
})
