import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TerminalAgentTurnNews } from '../../../../../runtime/push/notifications/terminal-agent-turn-news'
import { AgentTransitionDetector } from '../../../../observations/agent-transition-detector'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, ingestProgramStatusOsc, PANE, postHookEvent } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({
  getCohortAtEmit: () => ({})
}))

const SESSION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const COMMAND = { command: 'rm -rf "$(cat /tmp/profile-path)"' }
let root: string
let server: AgentHookServer

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-claude-permission-approval-'))
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: join(root, 'orca') })
})

afterEach(() => {
  server.stop()
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

async function hook(payload: Record<string, unknown>): Promise<void> {
  const response = await postHookEvent(server, buildBody({ session_id: SESSION, ...payload }))
  expect(response.status).toBe(204)
}

const row = () => server.getStatusSnapshotForPane(PANE)[0]

function approve(
  extra: { claudePermissionApproval?: true } = {
    claudePermissionApproval: true
  }
) {
  const current = row()!
  return server.inferQuestionAnswered({
    paneKey: PANE,
    baselineUpdatedAt: current.receivedAt,
    baselineStateStartedAt: current.stateStartedAt,
    baselinePrompt: current.prompt,
    baselineAgentType: current.agentType,
    ...extra
  })
}

async function waitOnPermission(): Promise<void> {
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'clean up' })
  await hook({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: COMMAND,
    tool_use_id: 'toolu_rm'
  })
  await hook({
    hook_event_name: 'PermissionRequest',
    tool_name: 'Bash',
    tool_input: COMMAND
  })
  expect(row()?.state).toBe('waiting')
}

// Claude sends nothing between the Yes and the approved tool finishing, which can take minutes.
it('clears a permission wait when the person approves it', async () => {
  await waitOnPermission()
  expect(approve()).toBe(true)
  expect(row()?.state).toBe('working')

  await hook({
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_input: COMMAND,
    tool_use_id: 'toolu_rm'
  })
  await hook({ hook_event_name: 'Stop', last_assistant_message: 'Done.' })
  expect(row()?.state).toBe('done')
})

// Claude queues dialogs; a Yes answers only the first, so the row must keep asking for the second.
it('keeps waiting while a second permission dialog is queued', async () => {
  const other = { command: 'rm -rf "$(cat /tmp/other-path)"' }
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'clean up' })
  await hook({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: COMMAND,
    tool_use_id: 'toolu_a'
  })
  await hook({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: other,
    tool_use_id: 'toolu_b'
  })
  await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: COMMAND })
  await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: other })
  expect(row()?.state).toBe('waiting')
  expect(approve()).toBe(false)
  expect(row()?.state).toBe('waiting')
})

function interrupt(): boolean {
  const current = row()!
  return server.inferInterrupt({
    paneKey: PANE,
    intent: 'ctrl-c',
    baselineUpdatedAt: current.receivedAt,
    baselineStateStartedAt: current.stateStartedAt,
    baselinePrompt: current.prompt,
    baselineAgentType: current.agentType
  })
}

const activity = (status: 'working' | 'permission' | 'idle') =>
  server.observeClaudeTerminalEvidence(PANE, { kind: 'activity', status })

// Both dialogs were queued before Claude reported the block, so the later sole call is the second's.
it('keeps and alerts for a later permission wait after an earlier queued dialog is approved', async () => {
  const alerts = recordAlerts()
  const other = { command: 'rm -rf "$(cat /tmp/other-path)"' }
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'clean up' })
  await hook({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: COMMAND,
    tool_use_id: 'toolu_a'
  })
  await hook({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: other,
    tool_use_id: 'toolu_b'
  })
  await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: COMMAND })
  await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: other })
  activity('permission')
  await hook({ hook_event_name: 'PostToolBatch', tool_calls: [{ tool_use_id: 'toolu_a' }] })
  activity('working')
  expect(row()?.state).toBe('waiting')
  await vi.advanceTimersByTimeAsync(5_000)
  expect(row()?.state).toBe('waiting')
  expect(alerts).toEqual([other.command])
})

/** Every needs-input alert the push lane sends, by the command the row asked about. */
function recordAlerts(): (string | undefined)[] {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const alerts: (string | undefined)[] = []
  const detector = new AgentTransitionDetector({
    resolveTabWorktreeId: () => 'wt-1',
    subscribeToPtyExit: () => () => {},
    now: () => Date.now()
  })
  const news = new TerminalAgentTurnNews({
    readHookRow: (paneKey) => detector.latestRow(paneKey),
    prepare: () => null,
    deliver: (_prepared, delivered) => {
      if (delivered.state === 'waiting') {
        alerts.push(delivered.toolInput)
      }
    },
    setTimer: () => ({ cancel: () => {} })
  })
  detector.subscribe((change) => news.observe(change))
  detector.attach(server)
  return alerts
}

const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } })
const pre = (command: string) =>
  hook({ hook_event_name: 'PreToolUse', ...bash(command), tool_use_id: `toolu_${command}` })
const post = (command: string) =>
  hook({ hook_event_name: 'PostToolUse', ...bash(command), tool_use_id: `toolu_${command}` })
// Claude names no tool_use_id on a PermissionRequest.
const ask = (command: string) => hook({ hook_event_name: 'PermissionRequest', ...bash(command) })
const report = (body: string) =>
  ingestProgramStatusOsc(server, `\x1b]7501;${body}:app=claude-code\x07`)

it('stays quiet when a PermissionRequest hook allowed the call, however long the tool runs', async () => {
  const alerts = recordAlerts()
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'build' })
  await pre('quick')
  await ask('quick')
  expect(row()?.state).toBe('waiting')
  await vi.advanceTimersByTimeAsync(400)
  await post('quick')
  await pre('slow')
  activity('permission')
  await ask('slow')
  await vi.advanceTimersByTimeAsync(400)
  activity('working')
  await vi.advanceTimersByTimeAsync(5_000)
  expect(row()?.state).toBe('working')
  expect(alerts).toEqual([])
})

it('alerts for the request still open when a hook answered its parallel sibling', async () => {
  const alerts = recordAlerts()
  const pending = `pending ${'x'.repeat(400)}`
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'build' })
  report('state=working')
  await pre(pending)
  await pre('allowed')
  await ask(pending)
  await vi.advanceTimersByTimeAsync(100)
  await ask('allowed')
  report('state=blocked:kind=permission')
  await post('allowed')
  expect(row()?.state).toBe('working')
  await vi.advanceTimersByTimeAsync(899)
  expect(alerts).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(alerts).toEqual([expect.stringContaining('pending xxx')])
  expect(row()?.state).toBe('waiting')
  await vi.advanceTimersByTimeAsync(5_000)
  expect(alerts).toHaveLength(1)
  expect(approve()).toBe(true)
  expect(row()?.state).toBe('working')
  expect(interrupt()).toBe(true)
  expect(row()?.state).toBe('done')
})

it('alerts for the pending request, not for the later one a hook answered, until it ends', async () => {
  const alerts = recordAlerts()
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'build' })
  await pre('pending')
  await pre('allowed')
  await ask('pending')
  await vi.advanceTimersByTimeAsync(100)
  await ask('allowed')
  await vi.advanceTimersByTimeAsync(5_000)
  expect(alerts).toEqual(['pending'])
  await post('allowed')
  expect(row()).toMatchObject({ state: 'waiting', toolInput: 'pending' })
  await post('pending')
  expect(row()?.state).toBe('working')
})

it('waits on the second pending request once the first is answered', async () => {
  const alerts = recordAlerts()
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'build' })
  await pre('first')
  await pre('second')
  await ask('first')
  await vi.advanceTimersByTimeAsync(100)
  await ask('second')
  await vi.advanceTimersByTimeAsync(5_000)
  await post('first')
  expect(row()).toMatchObject({ state: 'waiting', toolInput: 'second' })
  expect(row()?.awaitingPermissionHook).toBeUndefined()
  expect(alerts).toEqual(['first'])
  await post('second')
  expect(row()?.state).toBe('working')
})

// Claude reported the block on the first request, before the second one queued behind it.
it.each([
  ['second', 'was answered', true],
  ['first', 'is still open', false]
])(
  'alerts for the %s request when a dialog closed and the first %s',
  async (command, _is, ends) => {
    const alerts = recordAlerts()
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'build' })
    await pre('first')
    await pre('second')
    await ask('first')
    activity('permission')
    await ask('second')
    if (ends) {
      await post('first')
    }
    activity('working')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(alerts).toEqual([command])
    expect(row()).toMatchObject({ state: 'waiting', toolInput: command })
    expect(row()?.awaitingPermissionHook).toBeUndefined()
  }
)

// Esc can end a subagent's open calls without any hook.
it("drops a subagent's queued request when the next turn starts", async () => {
  const alerts = recordAlerts()
  const child = { agent_id: 'agent-1', agent_type: 'Explore' }
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'build' })
  for (const command of ['first', 'second']) {
    const toolUse = { ...bash(command), ...child, tool_use_id: `toolu_${command}` }
    await hook({ hook_event_name: 'PreToolUse', ...toolUse })
  }
  await hook({ hook_event_name: 'PermissionRequest', ...bash('first'), ...child })
  await vi.advanceTimersByTimeAsync(100)
  await hook({ hook_event_name: 'PermissionRequest', ...bash('second'), ...child })
  activity('permission')
  await vi.advanceTimersByTimeAsync(5_000)
  activity('idle')
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'next' })
  await pre('lead')
  expect(row()?.state).toBe('working')
  await post('lead')
  await hook({ hook_event_name: 'Stop', last_assistant_message: 'Done.' })
  expect(row()?.state).not.toBe('waiting')
  expect(alerts).toEqual(['first'])
})

it('settles a restored permission wait when Claude reports work after the dialog', async () => {
  recordAlerts()
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'build' })
  await pre('pending')
  await pre('allowed')
  await ask('pending')
  await ask('allowed')
  activity('permission')
  await post('allowed')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(row()?.state).toBe('waiting')
  activity('working')
  expect(row()?.state).toBe('working')
})

it("ends a subagent's restored permission wait with its own call", async () => {
  const alerts = recordAlerts()
  const child = { agent_id: 'agent-1', agent_type: 'Explore' }
  const call = (event: string, command: string) =>
    hook({
      hook_event_name: event,
      ...bash(command),
      ...child,
      ...(event === 'PermissionRequest' ? {} : { tool_use_id: `toolu_${command}` })
    })
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'build' })
  await call('PreToolUse', 'pending')
  await call('PreToolUse', 'allowed')
  await call('PermissionRequest', 'pending')
  await call('PermissionRequest', 'allowed')
  await call('PostToolUse', 'allowed')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(alerts).toEqual(['pending'])
  expect(row()?.state).toBe('waiting')
  await call('PostToolUse', 'pending')
  expect(row()?.state).toBe('working')
})

it.each([
  ['after the turn ended', true],
  ['before any turn', false]
])('alerts at once for a plugin call %s', async (_when, hadTurn) => {
  const alerts = recordAlerts()
  if (hadTurn) {
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'build' })
    await hook({ hook_event_name: 'Stop', last_assistant_message: 'Done.' })
    await vi.advanceTimersByTimeAsync(5_000)
  }
  await pre('plugin_pending')
  await pre('plugin_allowed')
  await ask('plugin_pending')
  expect(alerts).toEqual(['plugin_pending'])
  await ask('plugin_allowed')
  await post('plugin_allowed')
  expect(row()?.state).toBe('done')
  await vi.advanceTimersByTimeAsync(5_000)
  expect(alerts).toEqual(['plugin_pending'])
})

// A plugin call can outlive the lead's turn, so its Stop must not swallow the alert.
it('alerts for a plugin call whose lead turn stops right after it asked', async () => {
  const alerts = recordAlerts()
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'build' })
  await pre('plugin_pending')
  await ask('plugin_pending')
  await vi.advanceTimersByTimeAsync(300)
  await hook({ hook_event_name: 'Stop', last_assistant_message: 'Done.' })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(alerts).toEqual(['plugin_pending'])
})

// A fast hook answers before Orca's own PermissionRequest hook posts.
it.each([[['slow']], [['slow', 'quick']]])(
  'stays quiet when the dialogs of %j closed before their requests arrived',
  async (commands) => {
    const alerts = recordAlerts()
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'build' })
    activity('working')
    for (const command of commands) {
      await pre(command)
    }
    activity('permission')
    activity('working')
    for (const command of commands) {
      await ask(command)
    }
    await vi.advanceTimersByTimeAsync(5_000)
    expect(row()?.state).toBe('working')
    expect(alerts).toEqual([])
  }
)

// A background agent's dialog opens only after its own PermissionRequest hooks, here 2.5 s later.
it.each([
  ['before', ['first']],
  ['after', ['first', 'second']]
])(
  'keeps waiting on a background agent that asked %s another dialog was answered',
  async (when, expected) => {
    const alerts = recordAlerts()
    const call = (event: string, command: string) =>
      hook({
        hook_event_name: event,
        ...bash(command),
        agent_id: `agent-${command}`,
        agent_type: 'Explore',
        ...(event === 'PermissionRequest' ? {} : { tool_use_id: `toolu_${command}` })
      })
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'build' })
    activity('working')
    await call('PreToolUse', 'first')
    await call('PermissionRequest', 'first')
    activity('permission')
    await vi.advanceTimersByTimeAsync(3_000)
    await call('PreToolUse', 'second')
    if (when === 'before') {
      await call('PermissionRequest', 'second')
    }
    activity('working')
    await call('PostToolUse', 'first')
    if (when === 'after') {
      await call('PermissionRequest', 'second')
    }
    await vi.advanceTimersByTimeAsync(2_500)
    activity('permission')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(row()?.state).toBe('waiting')
    expect(alerts).toEqual(expected)
  }
)

it('alerts for a request whose dialog Claude reports only after it asked', async () => {
  const alerts = recordAlerts()
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'build' })
  activity('working')
  await pre('pending')
  await ask('pending')
  await vi.advanceTimersByTimeAsync(40)
  activity('permission')
  await vi.advanceTimersByTimeAsync(5_000)
  expect(alerts).toEqual(['pending'])
  expect(row()?.state).toBe('waiting')
})

it('alerts for a second request raised during the hold of an answered one', async () => {
  const alerts = recordAlerts()
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'build' })
  await pre('first')
  await ask('first')
  await vi.advanceTimersByTimeAsync(600)
  await post('first')
  await pre('second')
  await ask('second')
  await vi.advanceTimersByTimeAsync(999)
  expect(alerts).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(alerts).toEqual(['second'])
})

it('stays quiet when the call resumed, and alerts at once when the host stops during the hold', async () => {
  const alerts = recordAlerts()
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'build' })
  await pre('resumed')
  await ask('resumed')
  await pre('resumed')
  await vi.advanceTimersByTimeAsync(5_000)
  expect(row()?.state).toBe('working')
  expect(alerts).toEqual([])
  await pre('open')
  await ask('open')
  expect(alerts).toEqual([])
  server.stop()
  expect(alerts).toEqual(['open'])
})

it('alerts at once for a request that names no open call', async () => {
  const alerts = recordAlerts()
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'build' })
  await ask('unseen')
  expect(alerts).toEqual(['unseen'])
  await vi.advanceTimersByTimeAsync(5_000)
  expect(alerts).toEqual(['unseen'])
})

it('raises no wait for a held request after its turn was interrupted', async () => {
  const alerts = recordAlerts()
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'build' })
  await pre('open')
  await pre('allowed')
  await ask('open')
  await ask('allowed')
  await post('allowed')
  await vi.advanceTimersByTimeAsync(100)
  expect(interrupt()).toBe(true)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(alerts).toEqual([])
  expect(row()?.state).toBe('done')
})
