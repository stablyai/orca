import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
import { setClaudeApprovalHookRetired } from '../../../program-status/claude-approval-hook-state'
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
const tool = (id: string, command: string) => ({
  tool_name: 'Bash',
  tool_input: { command },
  tool_use_id: id
})
const APPROVE_RM = `kind=permission:msg=${btoa('approve Bash: rm -rf build')}`

// Order and delays as Claude 2.1.358 sends them: its report trails the PreToolUse hook by 30-80 ms.
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  setClaudeApprovalHookRetired(true)
  server = new AgentHookServer()
  await server.start({ env: 'production' })
  await hook('UserPromptSubmit', { prompt: 'clean up' })
  osc('working')
  await hook('PreToolUse', tool('toolu_read', 'cat a.txt'))
  await hook('PreToolUse', tool('toolu_rm', 'rm -rf build'))
  vi.advanceTimersByTime(60)
})

afterEach(() => {
  server.stop()
  setClaudeApprovalHookRetired(false)
  vi.useRealTimers()
})

it('lets a PermissionRequest hook claim the wait, and keeps it past the grace', async () => {
  osc(`blocked:${APPROVE_RM}`)
  await hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'rm -rf build' } })
  vi.advanceTimersByTime(5_000)
  expect(row()).toMatchObject({ state: 'waiting', toolName: 'Bash', toolInput: 'rm -rf build' })
  expect(row().interactivePrompt).toContain('approval')
})

it('shows the dialog after a short grace when no hook reports it, and follows the answer', async () => {
  osc(`blocked:${APPROVE_RM}`)
  vi.advanceTimersByTime(1_400)
  expect(row().state).toBe('working')
  vi.advanceTimersByTime(200)
  const asking = { prompt: 'clean up', toolInput: 'approve Bash: rm -rf build' }
  expect(row()).toMatchObject({ state: 'waiting', ...asking })
  osc('working')
  expect(row()).toMatchObject({ state: 'working', prompt: 'clean up' })
})

it('leaves the wait to the hook on a host that has it', async () => {
  setClaudeApprovalHookRetired(false)
  osc(`blocked:${APPROVE_RM}`)
  vi.advanceTimersByTime(60_000)
  expect(row().state).toBe('working')
})

it.each(['inside', 'after'])(
  'keeps asking when a parallel tool finishes %s the grace',
  async (when) => {
    osc(`blocked:${APPROVE_RM}`)
    vi.advanceTimersByTime(when === 'inside' ? 500 : 2_000)
    await hook('PostToolUse', tool('toolu_read', 'cat a.txt'))
    vi.advanceTimersByTime(1_100)
    expect(row()).toMatchObject({ state: 'waiting', toolInput: 'approve Bash: rm -rf build' })
    // Claude reports the answer before the approved tool's own hook.
    osc('working')
    await hook('PostToolUse', tool('toolu_rm', 'rm -rf build'))
    vi.advanceTimersByTime(5_000)
    expect(row().state).toBe('working')
  }
)

it.each(['Stop', 'UserPromptSubmit'])(
  'does not hold a finished or new turn on the old dialog: %s',
  async (event) => {
    osc(`blocked:${APPROVE_RM}`)
    vi.advanceTimersByTime(2_000)
    expect(row().state).toBe('waiting')
    await hook(event, { prompt: 'next', last_assistant_message: 'Done.', background_tasks: [] })
    expect(row().state).toBe(event === 'Stop' ? 'done' : 'working')
  }
)

it('leaves a question to its PreToolUse hook until it is answered', async () => {
  osc('blocked:kind=question')
  const question = { tool_name: 'AskUserQuestion', tool_use_id: 'toolu_ask' }
  await hook('PreToolUse', { ...question, tool_input: { questions: [{ question: 'Which?' }] } })
  await hook('PostToolUse', tool('toolu_read', 'cat a.txt'))
  vi.advanceTimersByTime(5_000)
  expect(row()).toMatchObject({ state: 'waiting', toolName: 'AskUserQuestion' })
  osc('working')
  await hook('PostToolUse', { ...question, tool_response: { answers: { 'Which?': 'A' } } })
  vi.advanceTimersByTime(5_000)
  expect(row().state).toBe('working')
})

const QUESTION = { tool_name: 'AskUserQuestion', tool_use_id: 'toolu_ask' }
const ASK = { ...QUESTION, tool_input: { questions: [{ question: 'Which?' }] } }
const ANSWER = { ...QUESTION, tool_response: { answers: { 'Which?': 'A' } } }

// Code Mode sends Poll and the question it waits for in the same millisecond (#95499).
it.each([
  ['main agent', {}],
  ['subagent', { agent_id: 'sub-1', agent_type: 'Explore' }]
])('keeps a %s question open when Poll starts after it', async (_owner, owner) => {
  await hook('PreToolUse', { ...ASK, ...owner })
  await hook('PreToolUse', {
    tool_name: 'Poll',
    tool_input: {},
    tool_use_id: 'toolu_poll',
    ...owner
  })
  expect(row()).toMatchObject({ state: 'waiting', toolName: 'AskUserQuestion' })
  expect(row().interactivePrompt).toContain('Which?')
  await hook('PostToolUse', { ...ANSWER, ...owner })
  expect(row().state).toBe('working')
  expect(row().interactivePrompt).toBeUndefined()
})

it('never replays an old dialog on the next prompt, but shows the next one like it', async () => {
  osc(`blocked:${APPROVE_RM}`)
  vi.advanceTimersByTime(300)
  await hook('Stop', { last_assistant_message: 'Done.', background_tasks: [] })
  await hook('UserPromptSubmit', { prompt: 'next' })
  // Claude may repeat what it shows; only a report after another state is a new dialog.
  osc(`blocked:${APPROVE_RM}`)
  vi.advanceTimersByTime(5_000)
  expect(row()).toMatchObject({ state: 'working', prompt: 'next' })

  osc('working')
  await hook('PreToolUse', tool('toolu_again', 'rm -rf build'))
  osc(`blocked:${APPROVE_RM}`)
  vi.advanceTimersByTime(1_600)
  expect(row()).toMatchObject({ state: 'waiting', toolInput: 'approve Bash: rm -rf build' })
})

it('does not reopen a question whose answer landed before the terminal report', async () => {
  osc('blocked:kind=question')
  await hook('PreToolUse', ASK)
  expect(row().state).toBe('waiting')
  vi.advanceTimersByTime(400)
  await hook('PostToolUse', ANSWER)
  expect(row().state).toBe('working')
  vi.advanceTimersByTime(5_000)
  await hook('PostToolUse', tool('toolu_read', 'cat a.txt'))
  expect(row().state).toBe('working')
})

it('moves on to an approval that opened behind an answered question', async () => {
  await hook('PreToolUse', ASK)
  osc('blocked:kind=question')
  vi.advanceTimersByTime(2_000)
  osc('working')
  osc(`blocked:${APPROVE_RM}`)
  await hook('PostToolUse', ANSWER)
  expect(row()).toMatchObject({ state: 'waiting', toolInput: 'approve Bash: rm -rf build' })
  await hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'rm -rf build' } })
  expect(row().interactivePrompt).toContain('approval')
  osc('working')
  await hook('PostToolUse', tool('toolu_rm', 'rm -rf build'))
  vi.advanceTimersByTime(5_000)
  expect(row().state).toBe('working')
})

const skill = (id: string) => ({ tool_name: 'Skill', tool_input: { skill: 'zz' }, tool_use_id: id })

// The asked call may be a twin of the one that ends, and its own hook can land after the report.
it.each([
  [
    'an identical call',
    tool('toolu_1', 'rm -rf a'),
    'approve Bash: rm -rf a',
    tool('toolu_2', 'rm -rf a')
  ],
  ['a call the dialog shows no input for', skill('toolu_1'), 'approve Skill', skill('toolu_2')],
  [
    'the last open call',
    tool('toolu_1', 'ls'),
    'approve Bash: rm -rf a',
    tool('toolu_2', 'rm -rf a')
  ]
])(
  "keeps asking when %s ends before the asked call's hook lands",
  async (_name, sibling, message, asked) => {
    await hook('PostToolUse', tool('toolu_read', 'cat a.txt'))
    await hook('PostToolUseFailure', tool('toolu_rm', 'rm -rf build'))
    await hook('PreToolUse', sibling)
    osc(`blocked:kind=permission:msg=${btoa(message)}`)
    vi.advanceTimersByTime(2_000)
    await hook('PostToolUse', sibling)
    expect(row()).toMatchObject({ state: 'waiting', toolInput: message })
    await hook('PreToolUse', asked)
    vi.advanceTimersByTime(2_000)
    expect(row()).toMatchObject({ state: 'waiting', toolInput: message })
    osc('working')
    await hook('PostToolUse', asked)
    vi.advanceTimersByTime(5_000)
    expect(row().state).toBe('working')
  }
)

it('keeps asking about the next dialog when the call a hook asked about ends', async () => {
  await hook('PreToolUse', skill('toolu_1'))
  await hook('PermissionRequest', skill('toolu_1'))
  osc(`blocked:kind=permission:msg=${btoa('approve Skill')}`)
  vi.advanceTimersByTime(3_000)
  osc('working')
  osc(`blocked:kind=permission:msg=${btoa('approve Skill')}`)
  await hook('PostToolUse', skill('toolu_1'))
  expect(row()).toMatchObject({ state: 'waiting', toolInput: 'approve Skill' })
  osc('working')
  expect(row().state).toBe('working')
})

it('keeps the grace running when a report only adds progress', async () => {
  osc(`blocked:${APPROVE_RM}`)
  vi.advanceTimersByTime(700)
  osc(`blocked:progress=40:${APPROVE_RM}`)
  vi.advanceTimersByTime(700)
  expect(row().state).toBe('working')
  vi.advanceTimersByTime(200)
  expect(row()).toMatchObject({ state: 'waiting', toolInput: 'approve Bash: rm -rf build' })
  // Nor does it reopen a dialog that a hook ended.
  await hook('Stop', { last_assistant_message: 'Done.', background_tasks: [] })
  osc(`blocked:progress=60:${APPROVE_RM}`)
  vi.advanceTimersByTime(5_000)
  expect(row().state).toBe('done')
})
