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
const tool = (id: string, command: string) => ({
  tool_name: 'Bash',
  tool_input: { command },
  tool_use_id: id
})
const APPROVE_RM = `kind=permission:msg=${btoa('approve Bash: rm -rf build')}`

// Order and delays as Claude 2.1.358 sends them: its report trails the PreToolUse hook by 30-80 ms.
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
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

it.each(['PostToolUse', 'PostToolUseFailure'])(
  "clears the wait on the approved tool's own %s, not on another tool's",
  async (event) => {
    osc(`blocked:${APPROVE_RM}`)
    vi.advanceTimersByTime(2_000)
    await hook(event, tool('toolu_read', 'cat a.txt'))
    expect(row().state).toBe('waiting')
    await hook('PreToolUse', tool('toolu_ls', 'ls'))
    await hook(event, tool('toolu_rm', 'rm -rf build'))
    expect(row().state).toBe('working')
    expect(row().toolInput ?? '').not.toContain('approve')
    vi.advanceTimersByTime(5_000)
    expect(row().state).toBe('working')
  }
)

it("clears a WebFetch wait, which Claude's dialog calls Fetch", async () => {
  const fetch = {
    tool_name: 'WebFetch',
    tool_input: { url: 'https://example.com/' },
    tool_use_id: 'toolu_fetch'
  }
  await hook('PreToolUse', fetch)
  osc(`blocked:kind=permission:msg=${btoa('approve Fetch: https://example.com/')}`)
  vi.advanceTimersByTime(2_000)
  await hook('PostToolUse', tool('toolu_read', 'cat a.txt'))
  expect(row().state).toBe('waiting')
  await hook('PostToolUse', fetch)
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

it.each([
  ['git status --short', 'git status'],
  ['git status', 'git status --short']
])('keeps asking about %s when %s finishes', async (asked, finished) => {
  await hook('PreToolUse', tool('toolu_finished', finished))
  osc(`blocked:kind=permission:msg=${btoa(`approve Bash: ${asked}`)}`)
  vi.advanceTimersByTime(20)
  // The asked call's own hook can land after the report.
  await hook('PreToolUse', tool('toolu_asked', asked))
  vi.advanceTimersByTime(2_000)
  await hook('PostToolUse', tool('toolu_finished', finished))
  expect(row()).toMatchObject({ state: 'waiting', toolInput: `approve Bash: ${asked}` })
  await hook('PostToolUse', tool('toolu_asked', asked))
  expect(row().state).toBe('working')
})

const file = (tool_name: string, tool_use_id: string) => ({
  tool_name,
  tool_input: { file_path: '/w/a.ts' },
  tool_use_id
})
const APPROVE_EDIT = `kind=permission:msg=${btoa('approve Update: /w/a.ts')}`

it.each([
  ['another command', tool('toolu_ls', 'ls'), APPROVE_RM, tool('toolu_next', 'rm -rf build')],
  ['a read of the same file', file('Read', 'toolu_r'), APPROVE_EDIT, file('Edit', 'toolu_e')]
])(
  "keeps asking when %s, the last open call, ends before the asked call's hook lands",
  async (_name, last, approve, asked) => {
    await hook('PostToolUse', tool('toolu_read', 'cat a.txt'))
    await hook('PostToolUse', tool('toolu_rm', 'rm -rf build'))
    await hook('PreToolUse', last)
    osc(`blocked:${approve}`)
    vi.advanceTimersByTime(2_000)
    await hook('PostToolUse', last)
    expect(row().state).toBe('waiting')
    await hook('PreToolUse', asked)
    expect(row().state).toBe('waiting')
    await hook('PostToolUse', asked)
    expect(row().state).toBe('working')
  }
)

it('keeps asking until both of two identical calls end', async () => {
  await hook('PreToolUse', tool('toolu_twin', 'rm -rf build'))
  osc(`blocked:${APPROVE_RM}`)
  vi.advanceTimersByTime(2_000)
  await hook('PostToolUse', tool('toolu_rm', 'rm -rf build'))
  expect(row()).toMatchObject({ state: 'waiting', toolInput: 'approve Bash: rm -rf build' })
  await hook('PostToolUse', tool('toolu_twin', 'rm -rf build'))
  expect(row().state).toBe('working')
})

it("keeps a relayed pane asking through its tools' results until Claude reports on", () => {
  const relay = (hookEventName: string, toolName: string, toolUseId: string) =>
    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        source: 'claude',
        hookEventName,
        toolUseId,
        payload: {
          state: 'working',
          prompt: 'x',
          agentType: 'claude',
          toolName,
          toolInput: '/w/a.ts'
        }
      },
      'ssh-1'
    )
  const report = (state: string) =>
    void ingestProgramStatusOsc(server, `\x1b]7501;state=${state}:app=claude-code\x07`, 'ssh-1')
  for (const [name, id] of [
    ['Read', 'toolu_r'],
    ['Edit', 'toolu_1'],
    ['Edit', 'toolu_2']
  ]) {
    relay('PreToolUse', name, id)
  }
  report(`blocked:${APPROVE_EDIT}`)
  vi.advanceTimersByTime(2_000)
  expect(row()).toMatchObject({ state: 'waiting', connectionId: 'ssh-1' })
  relay('PostToolUse', 'Read', 'toolu_r')
  expect(row().state).toBe('waiting')
  // Its twin may still be the one on screen.
  relay('PostToolUse', 'Edit', 'toolu_1')
  expect(row().state).toBe('waiting')
  report('working')
  expect(row().state).toBe('working')
})

it.each([
  ['folded', 'rm -rf  a \\\n    b\tc', 'approve Bash: rm -rf a \\ b c'],
  ['long', `rm -rf ${'a'.repeat(600)}`, `approve Bash: rm -rf ${'a'.repeat(600)}`]
])("clears the wait on a %s command's own result", async (_name, command, shown) => {
  await hook('PreToolUse', tool('toolu_asked', command))
  osc(`blocked:kind=permission:msg=${btoa(shown)}`)
  vi.advanceTimersByTime(2_000)
  expect(row().state).toBe('waiting')
  await hook('PostToolUse', tool('toolu_asked', command))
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
  await hook('PostToolUse', tool('toolu_rm', 'rm -rf build'))
  osc(`blocked:progress=60:${APPROVE_RM}`)
  vi.advanceTimersByTime(5_000)
  expect(row().state).toBe('working')
})
