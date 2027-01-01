import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sayNativeChatApprovalEnglish } from '#shared/native-chat/input/native-chat-interactive-prompt'
import { structuredAgentSessionAwaitedPrompt } from '#shared/agent-session/view/structured-agent-session-awaited-prompt'
import {
  agentSessionPendingQuestionFields,
  agentTurnNotificationFields
} from '#shared/notifications/agent-turn-notification-fields'
import { RelayAgentHookServer } from '../../../../../../wsl-guest/agent-hooks/server/agent-hook-server'
import { buildNotificationOptions } from '../../../../../notifications/notification-options'
import { TerminalAgentPhonePush } from '../../../../../runtime/push/notifications/terminal-agent-phone-push'
import { AgentTransitionDetector } from '../../../../observations/agent-transition-detector'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../../server.test-fixtures'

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

async function hook(
  payload: Record<string, unknown>,
  receiver: Parameters<typeof postHookEvent>[0] = server
): Promise<void> {
  const response = await postHookEvent(receiver, buildBody({ session_id: SESSION, ...payload }))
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

// The row keeps only the start of a plan's JSON, and a code comment is not its title.
it('names a waiting plan by its title', async () => {
  const plan = `${'Words first. '.repeat(20)}\n\n- \`\`\`sh\n  # install\n  \`\`\`\n\n# Rename "old" to C:\\new\n\n## Context\n\n${'Step. '.repeat(400)}`
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'plan it' })
  await hook({
    hook_event_name: 'PermissionRequest',
    tool_name: 'ExitPlanMode',
    tool_input: { plan }
  })
  expect(agentTurnNotificationFields(row(), 'waiting', null).agentPendingPrompt).toEqual({
    plan: 'Rename "old" to C:\\new'
  })
})

// The chat's status and its notification know a plan only by a shared name.
it('names a plan a chat waits on by its title', () => {
  const resolution = {
    state: 'pending',
    selectedOptionId: null,
    resolvedBy: null,
    resolvedAt: null
  } as const
  const subject = {
    kind: 'plan',
    text: '```sh\n# install\n```\n\n# Add a toggle\n\n## Context\n\nStep.'
  } as const
  const body = { kind: 'approval', title: 'Plan', subject, detail: null, resolution } as const
  const summary = structuredAgentSessionAwaitedPrompt([
    { itemId: 'i', revision: 1, sequence: 1, observedAt: 1, body: { ...body, options: [] } }
  ])
  const { body: text } = buildNotificationOptions({
    source: 'agent-task-complete',
    agentState: 'blocked',
    ...agentSessionPendingQuestionFields(
      { ...summary, pendingPromptIds: ['i'] },
      { type: 'prompt', prompt: { promptId: 'i' } }
    )
  })
  expect(text).toMatch(/Add a toggle$/)
})

it('does not name the first plan in the alert for a later request', () => {
  const awaitsApproval = {
    tool: sayNativeChatApprovalEnglish('planReviewTitle'),
    input: 'Add a toggle'
  }
  expect(
    agentSessionPendingQuestionFields(
      { awaitsApproval, pendingPromptIds: ['plan', 'command'] },
      { type: 'prompt', prompt: { promptId: 'command' } }
    )
  ).toEqual({})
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

const activity = (status: 'working' | 'permission' | 'idle') =>
  server.observeClaudeTerminalEvidence(PANE, { kind: 'activity', status })

// Both dialogs were queued before Claude reported the block, so the later sole call is the second's.
it('keeps a later permission wait after an earlier queued dialog is approved', async () => {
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
})

function watchPermissionAlerts() {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const detector = new AgentTransitionDetector({
    resolveTabWorktreeId: () => 'wt-1',
    subscribeToPtyExit: () => () => {},
    now: Date.now
  })
  const startedAt = Date.now()
  let stopHost = () => {}
  const alertedAt: number[] = []
  let hasWindow = false
  const push = new TerminalAgentPhonePush({
    hasWindow: () => hasWindow,
    readNotificationSettings: () => undefined,
    readWorkspaceLabels: () => ({}),
    isWorkspaceMuted: () => false,
    readOrchestration: () => undefined,
    readTerminalTitle: () => null,
    readHookRow: (paneKey) => detector.latestRow(paneKey),
    dispatch: () => alertedAt.push(Date.now() - startedAt),
    onClientEvent: () => () => {},
    setTimer: (run, delayMs) => {
      const timer = setTimeout(run, delayMs)
      return { cancel: () => clearTimeout(timer) }
    },
    onHostStop: (deliverNow) => ((stopHost = deliverNow), () => {}),
    now: Date.now
  })
  detector.subscribe((change) => push.observe(change))
  detector.attach(server)
  return {
    alertedAt,
    stopHost: () => stopHost(),
    setWindow: (open: boolean) => (hasWindow = open)
  }
}

// The user's own PermissionRequest hook can answer first, but a prompt that still waits must alert once.
it.each([
  { order: 'a hook answers it', settleAt: 400, alertedAt: [] },
  { order: 'nobody answers it', alertedAt: [1000] },
  { order: 'a second request joins it', joinAt: 300, settleAt: 400, alertedAt: [300] },
  { order: 'the host stops', stopAt: 300, alertedAt: [300] },
  // A new window replays the wait silently, and a closing one alerts for itself.
  { order: 'a window opens', windowAt: 300, windowOpen: true, alertedAt: [1000] },
  { order: 'a window closes', windowAt: 300, windowOpen: false, alertedAt: [] },
  { order: 'a hook answers it behind a subagent', subagentAt: 200, settleAt: 400, alertedAt: [] },
  // The subagent's hook takes over the row, so the lead's next hook releases it with the dialog still open.
  {
    order: 'a subagent and then a new lead call move the row',
    subagentAt: 200,
    leadAt: 300,
    leadHook: 'PreToolUse',
    alertedAt: [300]
  },
  {
    order: 'a subagent and then a failed lead call move the row',
    subagentAt: 200,
    leadAt: 300,
    leadHook: 'PostToolUseFailure',
    alertedAt: [300]
  }
])('alerts for a held permission request when $order', async (step) => {
  const { alertedAt, stopHost, setWindow } = watchPermissionAlerts()
  setWindow(step.windowOpen === false)
  let now = 0
  await waitOnPermission()
  while (now < 2000) {
    now += 100
    await vi.advanceTimersByTimeAsync(100)
    if (now === step.joinAt) {
      const other = { tool_name: 'Bash', tool_input: { command: 'ls /tmp' } }
      await hook({ hook_event_name: 'PreToolUse', ...other, tool_use_id: 'toolu_ls' })
      await hook({ hook_event_name: 'PermissionRequest', ...other })
    }
    const read = { tool_name: 'Read', tool_input: { file_path: '/tmp/notes' } }
    if (now === step.subagentAt) {
      const subagent = { agent_id: 'agent-1', agent_type: 'Explore', tool_use_id: 'toolu_child' }
      await hook({ hook_event_name: 'PreToolUse', ...read, ...subagent })
    }
    if (now === step.leadAt) {
      await hook({ hook_event_name: step.leadHook, ...read, tool_use_id: 'toolu_read' })
    }
    if (now === step.settleAt) {
      await hook({
        hook_event_name: 'PostToolUse',
        tool_name: 'Bash',
        tool_input: COMMAND,
        tool_use_id: 'toolu_rm'
      })
    }
    if (now === step.stopAt) {
      stopHost()
    }
    if (now === step.windowAt) {
      setWindow(step.windowOpen === true)
    }
  }
  expect(alertedAt).toEqual(step.alertedAt)
})

async function withRelay(run: (relay: RelayAgentHookServer) => Promise<void>): Promise<void> {
  const relay = new RelayAgentHookServer({
    endpointDir: join(root, 'relay'),
    env: 'production',
    forward: (envelope) => server.ingestRemote(envelope, 'ssh:host-1')
  })
  try {
    await relay.start({ publishEndpoint: false })
    await run(relay)
  } finally {
    relay.stop()
  }
}

// Only the relay knows a subagent's request is still open once the lead's new turn takes over the row.
it("alerts for a relayed subagent's open permission request when the lead starts a new turn", async () => {
  const { alertedAt } = watchPermissionAlerts()
  await withRelay(async (relay) => {
    const subagent = { prompt_id: 'prompt-1', agent_id: 'agent-1', agent_type: 'Explore' }
    const command = { tool_name: 'Bash', tool_input: COMMAND }
    const first = { hook_event_name: 'UserPromptSubmit', prompt_id: 'prompt-1', prompt: 'clean up' }
    await hook(first, relay)
    await hook({ hook_event_name: 'SubagentStart', ...subagent }, relay)
    await hook(
      { hook_event_name: 'PreToolUse', ...subagent, ...command, tool_use_id: 'toolu_child' },
      relay
    )
    await hook({ hook_event_name: 'PermissionRequest', ...subagent, ...command }, relay)
    await vi.advanceTimersByTimeAsync(200)
    await hook({ hook_event_name: 'Stop', prompt_id: 'prompt-1' }, relay)
    expect(row()?.state).toBe('waiting')
    await vi.advanceTimersByTimeAsync(50)
    await hook(
      { hook_event_name: 'UserPromptSubmit', prompt_id: 'prompt-2', prompt: 'next task' },
      relay
    )
    expect(row()?.state).toBe('working')
    await vi.advanceTimersByTimeAsync(2000)
    expect(alertedAt).toEqual([250])
  })
})

// Both searches show the same folder as their summary, so only their request ids tell them apart.
it.each([
  { answered: ['alpha'], alertedAt: [200] },
  { answered: ['alpha', 'beta'], alertedAt: [] }
])('settles relayed parallel searches only once all are answered: $answered', async (step) => {
  const { alertedAt } = watchPermissionAlerts()
  const search = (pattern: string) => ({
    tool_name: 'Grep',
    tool_input: { pattern, path: '/srv/app' }
  })
  await withRelay(async (relay) => {
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'search' }, relay)
    for (const pattern of ['beta', 'alpha']) {
      const call = { ...search(pattern), tool_use_id: `toolu_${pattern}` }
      await hook({ hook_event_name: 'PreToolUse', ...call }, relay)
    }
    for (const pattern of ['beta', 'alpha']) {
      await hook({ hook_event_name: 'PermissionRequest', ...search(pattern) }, relay)
    }
    await vi.advanceTimersByTimeAsync(200)
    for (const pattern of step.answered.toReversed()) {
      const call = { ...search(pattern), tool_use_id: `toolu_${pattern}` }
      await hook({ hook_event_name: 'PostToolUse', ...call }, relay)
    }
    await vi.advanceTimersByTimeAsync(2000)
    expect(alertedAt).toEqual(step.alertedAt)
  })
})
