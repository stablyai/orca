import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentHookRelayEnvelope } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import { syncCustomCliProcessConfigs } from '#shared/agent-status/process/custom-cli-process-registry'
import { RelayAgentHookServer } from '../../../../../../wsl-guest/agent-hooks/server/agent-hook-server'
import { AgentHookServer } from '../../../agent-hook-server'
import { HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS } from '../../../program-status/hook-precedence'
import { buildBody, ingestProgramStatusOsc, PANE, postHookEvent } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({
  getCohortAtEmit: () => ({})
}))

const SESSION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const CUSTOM_CLAUDE_PATH = '/hook/custom/claude/work-claude'
const HTTP_STATUS_PATH = '/hook/custom/status/web-agent'
const BUILTIN_CLAUDE_PATH = '/hook/claude'
const COMMAND = { command: 'pnpm test' }

let root: string
let server: AgentHookServer
const relays: RelayAgentHookServer[] = []

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  syncCustomCliProcessConfigs([])
  root = mkdtempSync(join(tmpdir(), 'orca-custom-claude-rules-'))
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: join(root, 'orca') })
})

afterEach(() => {
  for (const relay of relays.splice(0)) {
    relay.stop()
  }
  server.stop()
  vi.useRealTimers()
  syncCustomCliProcessConfigs([])
  rmSync(root, { recursive: true, force: true })
})

async function postHook(
  receiver: Pick<AgentHookServer, 'buildPtyEnv'>,
  payload: Record<string, unknown>,
  path: string
): Promise<void> {
  const response = await postHookEvent(
    receiver,
    buildBody({ session_id: SESSION, ...payload }),
    path
  )
  expect(response.status).toBe(204)
}

async function postStatusLineModel(modelId: string): Promise<void> {
  const env = server.buildPtyEnv()
  const response = await fetch(`http://127.0.0.1:${env.ORCA_AGENT_HOOK_PORT}/statusline/claude`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Connection: 'close',
      'X-Orca-Agent-Hook-Token': env.ORCA_AGENT_HOOK_TOKEN
    },
    body: JSON.stringify({
      paneKey: PANE,
      payload: JSON.stringify({ session_id: SESSION, model: { id: modelId } })
    })
  })
  expect(response.status).toBe(204)
}

const currentRow = () => server.getStatusSnapshotForPane(PANE)[0]

function baselineForCurrentRow() {
  const current = currentRow()
  if (!current) {
    throw new Error('Expected active status row for pane')
  }
  return {
    paneKey: PANE,
    baselineUpdatedAt: current.receivedAt,
    baselineStateStartedAt: current.stateStartedAt,
    baselinePrompt: current.prompt,
    baselineAgentType: current.agentType
  }
}

it('applies Claude Code rules to a custom Claude agent while keeping its custom agentType', async () => {
  await postHook(
    server,
    { hook_event_name: 'SessionStart', source: 'startup', model: 'claude-opus-5-6' },
    CUSTOM_CLAUDE_PATH
  )
  await postHook(
    server,
    { hook_event_name: 'UserPromptSubmit', prompt: 'ship fix' },
    CUSTOM_CLAUDE_PATH
  )

  expect(currentRow()?.agentType).toBe('work-claude')
  expect(currentRow()?.harness).toBe('claude')
  expect(currentRow()?.model).toBe('claude-opus-5-6')

  // Single Esc in a menu keeps working.
  expect(
    server.inferInterrupt({
      ...baselineForCurrentRow(),
      intent: 'plain-escape',
      inputCount: 1
    })
  ).toBe(false)
  expect(currentRow()?.state).toBe('working')

  // Real cancel via terminal activity ends the turn and suppresses late working tool hooks.
  server.observeClaudeTerminalEvidence(PANE, { kind: 'activity', status: 'working' })
  server.observeClaudeTerminalEvidence(PANE, { kind: 'input', data: '\x1b', fromUser: true })
  server.observeClaudeTerminalEvidence(PANE, { kind: 'activity', status: 'idle' })
  expect(currentRow()?.state).toBe('done')
  expect(currentRow()?.interrupted).toBe(true)
  expect(currentRow()?.agentType).toBe('work-claude')
  expect(currentRow()?.harness).toBe('claude')

  await postHook(
    server,
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: COMMAND,
      tool_use_id: 'toolu_late'
    },
    CUSTOM_CLAUDE_PATH
  )
  expect(currentRow()?.state).toBe('done')
  expect(currentRow()?.interrupted).toBe(true)

  // Permission approved via window shows working at once and keeps custom identity + model.
  await postHook(
    server,
    { hook_event_name: 'UserPromptSubmit', prompt: 'run tests' },
    CUSTOM_CLAUDE_PATH
  )
  await postHook(
    server,
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: COMMAND,
      tool_use_id: 'toolu_1'
    },
    CUSTOM_CLAUDE_PATH
  )
  await postHook(
    server,
    { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: COMMAND },
    CUSTOM_CLAUDE_PATH
  )
  expect(currentRow()?.state).toBe('waiting')
  expect(
    server.inferQuestionAnswered({
      ...baselineForCurrentRow(),
      claudePermissionApproval: true
    })
  ).toBe(true)
  expect(currentRow()?.state).toBe('working')
  expect(currentRow()?.permissionSettled).toBe(true)
  expect(currentRow()?.agentType).toBe('work-claude')
  expect(currentRow()?.harness).toBe('claude')
  expect(currentRow()?.model).toBe('claude-opus-5-6')
  await postHook(
    server,
    {
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: COMMAND,
      tool_use_id: 'toolu_1'
    },
    CUSTOM_CLAUDE_PATH
  )

  // Permission approved via terminal activity also clears waiting immediately.
  await postHook(
    server,
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: COMMAND,
      tool_use_id: 'toolu_2'
    },
    CUSTOM_CLAUDE_PATH
  )
  await postHook(
    server,
    { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: COMMAND },
    CUSTOM_CLAUDE_PATH
  )
  expect(currentRow()?.state).toBe('waiting')
  server.observeClaudeTerminalEvidence(PANE, { kind: 'activity', status: 'permission' })
  server.observeClaudeTerminalEvidence(PANE, { kind: 'activity', status: 'working' })
  expect(currentRow()?.state).toBe('working')
  expect(currentRow()?.agentType).toBe('work-claude')
  expect(currentRow()?.harness).toBe('claude')
  expect(currentRow()?.model).toBe('claude-opus-5-6')
  await postHook(
    server,
    {
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: COMMAND,
      tool_use_id: 'toolu_2'
    },
    CUSTOM_CLAUDE_PATH
  )

  // Esc on AskUserQuestion clears the wait and keeps model + custom identity.
  await postHook(
    server,
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'AskUserQuestion',
      tool_input: { questions: [{ question: 'Proceed?', options: [{ label: 'Yes' }] }] },
      tool_use_id: 'toolu_q'
    },
    CUSTOM_CLAUDE_PATH
  )
  expect(currentRow()?.state).toBe('waiting')
  expect(
    server.inferInterrupt({
      ...baselineForCurrentRow(),
      intent: 'plain-escape',
      inputCount: 1
    })
  ).toBe(true)
  expect(currentRow()?.state).toBe('working')
  expect(currentRow()?.agentType).toBe('work-claude')
  expect(currentRow()?.harness).toBe('claude')
  expect(currentRow()?.model).toBe('claude-opus-5-6')

  // /model updates immediately and is not blanked by the next event.
  await postStatusLineModel('claude-sonnet-5-6')
  expect(currentRow()?.model).toBe('claude-sonnet-5-6')

  await postHook(
    server,
    {
      hook_event_name: 'PostModelSwitch',
      from_model: 'claude-opus-5-6',
      to_model: 'claude-sonnet-5-6',
      requested_model: 'sonnet',
      source: 'command',
      prompt_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    },
    CUSTOM_CLAUDE_PATH
  )
  expect(currentRow()?.providerSession?.model).toBe('sonnet')
  expect(currentRow()?.state).toBe('working')

  await postHook(
    server,
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'Read',
      tool_input: { file_path: 'a.ts' },
      tool_use_id: 'toolu_read'
    },
    CUSTOM_CLAUDE_PATH
  )
  expect(currentRow()?.model).toBe('claude-sonnet-5-6')

  // Claude's own OSC 7501 status report after Stop keeps the custom name and harness
  // both during the hook-precedence yield window and once OSC 7501 takes over.
  await postHook(
    server,
    { hook_event_name: 'Stop', last_assistant_message: 'Done.' },
    CUSTOM_CLAUDE_PATH
  )
  expect(currentRow()?.state).toBe('done')

  vi.advanceTimersByTime(1_000)
  ingestProgramStatusOsc(server, '\x1b]7501;state=working:app=claude-code\x07')
  expect(currentRow()?.agentType).toBe('work-claude')
  expect(currentRow()?.harness).toBe('claude')

  vi.advanceTimersByTime(HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS)
  expect(currentRow()?.state).toBe('working')
  expect(currentRow()?.agentType).toBe('work-claude')
  expect(currentRow()?.harness).toBe('claude')
})

it('applies Esc, cancel, and permission approval through the WSL/SSH relay with no settings', async () => {
  const forwarded: AgentHookRelayEnvelope[] = []
  const relay = new RelayAgentHookServer({
    endpointDir: join(root, 'relay'),
    env: 'production',
    forward: (envelope) => {
      forwarded.push(envelope)
      server.ingestRemote(envelope, 'ssh:remote-1')
    }
  })
  relays.push(relay)
  await relay.start({ publishEndpoint: false })

  await postHook(
    relay,
    { hook_event_name: 'SessionStart', source: 'startup', model: 'claude-opus-5-6' },
    CUSTOM_CLAUDE_PATH
  )
  await postHook(
    relay,
    { hook_event_name: 'UserPromptSubmit', prompt: 'remote work' },
    CUSTOM_CLAUDE_PATH
  )
  expect(forwarded.at(-1)?.payload.agentType).toBe('work-claude')
  expect(forwarded.at(-1)?.payload.harness).toBe('claude')

  // Real Esc on the relay ends the turn with no settings loaded.
  relay.claudeTerminalInterrupts.observe(PANE, { kind: 'activity', status: 'working' })
  relay.claudeTerminalInterrupts.observe(PANE, { kind: 'input', data: '\x1b', fromUser: true })
  relay.claudeTerminalInterrupts.observe(PANE, { kind: 'activity', status: 'idle' })
  expect(forwarded.at(-1)?.payload.state).toBe('done')
  expect(forwarded.at(-1)?.payload.interrupted).toBe(true)
  expect(forwarded.at(-1)?.payload.agentType).toBe('work-claude')
  expect(forwarded.at(-1)?.payload.harness).toBe('claude')

  // Ctrl+C on the relay ends the turn and suppresses a late working tool hook.
  await postHook(
    relay,
    { hook_event_name: 'UserPromptSubmit', prompt: 'cancel me' },
    CUSTOM_CLAUDE_PATH
  )
  const workingEnvelope = forwarded.at(-1)
  expect(
    relay.inferInterrupt({
      paneKey: PANE,
      intent: 'ctrl-c',
      hostTurnRevision: workingEnvelope?.hostTurnRevision,
      launchToken: workingEnvelope?.launchToken,
      providerSession: workingEnvelope?.providerSession
    })
  ).toBe(true)
  expect(forwarded.at(-1)?.payload.state).toBe('done')
  expect(forwarded.at(-1)?.payload.interrupted).toBe(true)

  const countAfterCancel = forwarded.length
  await postHook(
    relay,
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: COMMAND,
      tool_use_id: 'toolu_late_relay'
    },
    CUSTOM_CLAUDE_PATH
  )
  expect(forwarded.length).toBe(countAfterCancel)

  // Permission approval clears waiting on the host immediately, and the relay stamps permissionSettled once clear.
  await postHook(
    relay,
    { hook_event_name: 'UserPromptSubmit', prompt: 'approve remote' },
    CUSTOM_CLAUDE_PATH
  )
  await postHook(
    relay,
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: COMMAND,
      tool_use_id: 'toolu_rel'
    },
    CUSTOM_CLAUDE_PATH
  )
  await postHook(
    relay,
    { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: COMMAND },
    CUSTOM_CLAUDE_PATH
  )
  expect(currentRow()?.state).toBe('waiting')
  expect(
    server.inferQuestionAnswered({
      ...baselineForCurrentRow(),
      claudePermissionApproval: true
    })
  ).toBe(true)
  expect(currentRow()?.state).toBe('working')
  expect(currentRow()?.agentType).toBe('work-claude')
  expect(currentRow()?.harness).toBe('claude')

  await postHook(
    relay,
    {
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: COMMAND,
      tool_use_id: 'toolu_rel'
    },
    CUSTOM_CLAUDE_PATH
  )
  expect(forwarded.at(-1)?.payload.permissionSettled).toBe(true)
})

it('leaves HTTP-status custom agents and built-in Claude unchanged', async () => {
  // Generic HTTP-status custom agent gets no harness and does not inherit Claude's Esc-navigation rule.
  const httpResponse = await postHookEvent(
    server,
    {
      paneKey: PANE,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      env: 'production',
      payload: { status: 'working', prompt: 'webhook build' }
    },
    HTTP_STATUS_PATH
  )
  expect(httpResponse.status).toBe(204)
  expect(currentRow()?.agentType).toBe('web-agent')
  expect(currentRow()?.harness).toBeUndefined()
  expect(
    server.inferInterrupt({
      ...baselineForCurrentRow(),
      intent: 'plain-escape',
      inputCount: 1
    })
  ).toBe(true)
  expect(currentRow()?.state).toBe('done')
  expect(currentRow()?.interrupted).toBe(true)

  // Built-in Claude stays harness-free and keeps its existing rules.
  await postHook(
    server,
    { hook_event_name: 'SessionStart', source: 'startup', model: 'claude-opus-5-6' },
    BUILTIN_CLAUDE_PATH
  )
  await postHook(
    server,
    { hook_event_name: 'UserPromptSubmit', prompt: 'builtin work' },
    BUILTIN_CLAUDE_PATH
  )
  expect(currentRow()?.agentType).toBe('claude')
  expect(currentRow()?.harness).toBeUndefined()
  expect(
    server.inferInterrupt({
      ...baselineForCurrentRow(),
      intent: 'plain-escape',
      inputCount: 1
    })
  ).toBe(false)
  expect(currentRow()?.state).toBe('working')

  await postHook(
    server,
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: COMMAND,
      tool_use_id: 'toolu_bi'
    },
    BUILTIN_CLAUDE_PATH
  )
  await postHook(
    server,
    { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: COMMAND },
    BUILTIN_CLAUDE_PATH
  )
  expect(
    server.inferQuestionAnswered({
      ...baselineForCurrentRow(),
      claudePermissionApproval: true
    })
  ).toBe(true)
  expect(currentRow()?.state).toBe('working')
  expect(currentRow()?.agentType).toBe('claude')
  expect(currentRow()?.harness).toBeUndefined()
})
