import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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

it('keeps a permission wait for a submit that is not a Yes', async () => {
  await waitOnPermission()
  expect(approve({})).toBe(false)
  expect(row()?.state).toBe('waiting')
})

it('leaves an MCP elicitation to its own result hook', async () => {
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'sign in' })
  await hook({
    hook_event_name: 'Elicitation',
    mcp_server_name: 'docs',
    message: 'Pick one'
  })
  expect(row()?.state).toBe('waiting')
  expect(approve()).toBe(false)
  expect(row()?.state).toBe('waiting')
})

it('does not treat a permission Yes as an AskUserQuestion answer', async () => {
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'ask me' })
  await hook({
    hook_event_name: 'PreToolUse',
    tool_name: 'AskUserQuestion',
    tool_input: {
      questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }]
    },
    tool_use_id: 'toolu_ask'
  })
  expect(row()?.state).toBe('waiting')
  expect(approve()).toBe(false)
  expect(approve({})).toBe(true)
  expect(row()?.state).toBe('working')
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

// A sibling subagent's hook restates the lead's wait under its own hook name.
it('clears a lead permission wait after a sibling subagent hook', async () => {
  await waitOnPermission()
  await hook({
    hook_event_name: 'PreToolUse',
    tool_name: 'Read',
    tool_input: { file_path: '/tmp/a' },
    tool_use_id: 'toolu_child',
    agent_id: 'child-1',
    agent_type: 'Explore'
  })
  expect(row()?.state).toBe('waiting')
  expect(approve()).toBe(true)
  expect(row()?.state).toBe('working')
})

const activity = (status: 'working' | 'permission' | 'idle') =>
  server.observeClaudeTerminalEvidence(PANE, { kind: 'activity', status })

// Escape on the dialog also goes idle without a hook; that case stays open (#72261).
it('keeps a permission wait when Claude goes idle from the dialog', async () => {
  await waitOnPermission()
  activity('permission')
  activity('idle')
  expect(row()?.state).toBe('waiting')
})

it('clears a permission wait when Claude resumes from the dialog', async () => {
  await waitOnPermission()
  activity('permission')
  activity('working')
  expect(row()?.state).toBe('working')
})

// Auto-approved calls never block, so working alone says nothing about the request.
it('keeps a permission wait for working activity with no dialog shown', async () => {
  await waitOnPermission()
  activity('working')
  expect(row()?.state).toBe('waiting')
})

it('clears a lead permission wait restated by a sibling subagent hook on approval', async () => {
  await waitOnPermission()
  activity('permission')
  await hook({
    hook_event_name: 'PreToolUse',
    tool_name: 'Read',
    tool_input: { file_path: '/tmp/a' },
    tool_use_id: 'toolu_child',
    agent_id: 'child-1',
    agent_type: 'Explore'
  })
  activity('working')
  expect(row()?.state).toBe('working')
})

// Claude reports the block before its PermissionRequest hook lands.
it('clears a permission wait whose hook lands after Claude reports the dialog', async () => {
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'clean up' })
  await hook({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: COMMAND,
    tool_use_id: 'toolu_rm'
  })
  activity('permission')
  await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: COMMAND })
  activity('working')
  expect(row()?.state).toBe('working')
})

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

// A plugin's call has no agent id and can outlive the lead's turn.
it('keeps a plugin permission wait when Claude resumes from its dialog', async () => {
  const plugin = { command: 'ls /tmp/plugin' }
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'clean up' })
  await hook({ hook_event_name: 'Stop', last_assistant_message: 'Done.' })
  await hook({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: plugin,
    tool_use_id: 'toolu_plugin_1'
  })
  await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: plugin })
  expect(row()?.state).toBe('waiting')
  activity('permission')
  activity('working')
  expect(row()?.state).toBe('waiting')
})

function writeToolResultTranscript(
  filePath: string,
  toolUseId: string,
  result: { isError: boolean; text: string }
): void {
  const entry = {
    type: 'user',
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: toolUseId,
          is_error: result.isError,
          content: result.text
        }
      ]
    }
  }
  writeFileSync(filePath, `${JSON.stringify(entry)}\n`, 'utf8')
}

async function waitOnPermissionWithTranscript(transcriptPath: string): Promise<void> {
  await hook({
    hook_event_name: 'UserPromptSubmit',
    prompt: 'clean up',
    transcript_path: transcriptPath
  })
  await hook({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: COMMAND,
    tool_use_id: 'toolu_rm',
    transcript_path: transcriptPath
  })
  await hook({
    hook_event_name: 'PermissionRequest',
    tool_name: 'Bash',
    tool_input: COMMAND,
    transcript_path: transcriptPath
  })
  expect(row()?.state).toBe('waiting')
}

const USER_DENIED_TEXT =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed."

// Real Claude Code Esc/No sequence: OSC 7501 reports working then idle, and writes a user-denied tool_result.
it('cancels the turn when idle follows a dismissed permission dialog with a user-denied transcript record', async () => {
  const transcriptPath = join(root, `${SESSION}.jsonl`)
  await waitOnPermissionWithTranscript(transcriptPath)
  activity('permission')
  activity('working')
  expect(row()?.state).toBe('working')

  writeToolResultTranscript(transcriptPath, 'toolu_rm', { isError: true, text: USER_DENIED_TEXT })
  activity('idle')

  await vi.waitFor(() => {
    expect(row()?.state).toBe('done')
  })
  expect(row()?.interrupted).toBe(true)
  expect(row()?.mainAgent?.state).toBe('done')
  expect(row()?.mainAgent?.outcome).toBe('cancellation')
})

it('cancels a waiting turn when Claude goes directly from permission to idle with a user-denied record', async () => {
  const transcriptPath = join(root, `${SESSION}.jsonl`)
  await waitOnPermissionWithTranscript(transcriptPath)
  activity('permission')
  writeToolResultTranscript(transcriptPath, 'toolu_rm', { isError: true, text: USER_DENIED_TEXT })
  activity('idle')

  await vi.waitFor(() => {
    expect(row()?.state).toBe('done')
  })
  expect(row()?.interrupted).toBe(true)
  expect(row()?.mainAgent?.outcome).toBe('cancellation')
})

it('settles only the lead turn when a sibling subagent is still working on direct permission-to-idle denial', async () => {
  const transcriptPath = join(root, `${SESSION}.jsonl`)
  await waitOnPermissionWithTranscript(transcriptPath)
  activity('permission')
  await hook({
    hook_event_name: 'SubagentStart',
    agent_id: 'child-1',
    agent_type: 'Explore',
    transcript_path: transcriptPath
  })
  expect(row()?.state).toBe('waiting')

  writeToolResultTranscript(transcriptPath, 'toolu_rm', { isError: true, text: USER_DENIED_TEXT })
  activity('idle')

  await vi.waitFor(() => {
    expect(row()?.mainAgent?.state).toBe('done')
  })
  expect(row()?.mainAgent?.outcome).toBe('cancellation')
  expect(row()?.state).toBe('working')

  await hook({
    hook_event_name: 'SubagentStop',
    agent_id: 'child-1',
    agent_type: 'Explore',
    transcript_path: transcriptPath
  })
  expect(row()?.state).toBe('done')
})

it('announces a live permission when a newer parallel request is answered by a hook', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const alerts: (string | undefined)[] = []
  server.setListener((event) => {
    if (event.payload.state === 'waiting' && !event.payload.claudePermissionWait) {
      alerts.push(event.toolUseId)
    }
  })
  const tool = (name: string) => ({
    tool_name: 'Bash',
    tool_input: { command: `printf '${name}'` },
    tool_use_id: `toolu_${name}`
  })
  const permission = async (name: string) => {
    const { tool_use_id: _omitted, ...fields } = tool(name)
    await hook({ hook_event_name: 'PermissionRequest', ...fields })
  }

  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'run commands' })
  await hook({ hook_event_name: 'PreToolUse', ...tool('a') })
  await hook({ hook_event_name: 'PreToolUse', ...tool('b') })
  await permission('a')
  await vi.advanceTimersByTimeAsync(100)
  await permission('b')
  await hook({ hook_event_name: 'PostToolUse', ...tool('b') })
  expect(alerts).toEqual([])
  const newestHookAt = row()!.receivedAt
  await vi.advanceTimersByTimeAsync(1_100)
  expect(alerts).toEqual(['toolu_a'])
  expect(row()!.receivedAt).toBeGreaterThan(newestHookAt)
  expect(row()?.state).toBe('waiting')

  await hook({ hook_event_name: 'PreToolUse', ...tool('c') })
  await permission('c')
  await hook({ hook_event_name: 'PostToolUse', ...tool('a') })
  await vi.advanceTimersByTimeAsync(1_100)
  expect(alerts).toEqual(['toolu_a'])

  await hook({ hook_event_name: 'PostToolUse', ...tool('c') })
  await hook({ hook_event_name: 'PreToolUse', ...tool('d') })
  await permission('d')
  await hook({ hook_event_name: 'PreToolUse', ...tool('d') })
  expect(row()?.state).toBe('working')
  await vi.advanceTimersByTimeAsync(1_100)
  expect(alerts).toEqual(['toolu_a'])
  expect(row()?.state).toBe('working')
})
