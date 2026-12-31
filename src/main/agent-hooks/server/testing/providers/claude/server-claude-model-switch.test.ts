import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createHookListenerState } from '#shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '#shared/agent-hook-listener/normalization/normalize-hook-payload'
import { buildAgentResumeStartupPlan } from '#shared/agent-launch/startup/tui-agent-resume-startup'
import { buildRelayHookEnvelope } from '../../../../../../wsl-guest/agent-hooks/publication/agent-hook-envelope-build'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, GOOD_PANE, PANE, postHookEvent } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const SESSION = '60ccd333-cdcd-452b-b583-ffefd1771b53'
const TURN = 'b1f6c1de-6a0e-4a57-9d0c-3f1f5f0f7a11'
let server: AgentHookServer
let userDataPath: string
const row = () => server.getStatusSnapshotForPane(PANE)[0]!
const hook = async (hook_event_name: string, payload: Record<string, unknown>): Promise<void> => {
  const body = buildBody({ session_id: SESSION, hook_event_name, ...payload })
  expect((await postHookEvent(server, body)).status).toBe(204)
}
// Fields as Claude Code 2.1.358 sent them; every switch has a prompt_id no turn uses.
const modelSwitch = (source: string, requested_model: string | null, to_model: string) =>
  hook('PostModelSwitch', {
    prompt_id: randomUUID(),
    from_model: 'claude-opus-5-6',
    to_model,
    requested_model,
    source
  })
const resume = (launch: { agentArgs?: string; agentCommand?: string }) =>
  buildAgentResumeStartupPlan({
    agent: 'claude',
    platform: 'linux',
    cmdOverrides: {},
    ...launch,
    providerSession: row().providerSession!
  })!

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-claude-model-switch-'))
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath })
  await hook('SessionStart', { source: 'startup', model: 'claude-opus-5-6' })
  await hook('UserPromptSubmit', { prompt: 'lead work', prompt_id: TURN })
})

afterEach(() => {
  server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

it('resumes on the model a person chose, not on one Claude fell back to', async () => {
  await modelSwitch('command', 'opusplan', 'claude-sonnet-5-6')
  await modelSwitch('auto', null, 'claude-opus-4-8')
  expect(resume({ agentArgs: '--model opus --verbose' }).launchCommand).toBe(
    `claude '--verbose' '--model' 'opusplan' '--resume' '${SESSION}'`
  )
  await modelSwitch('sdk', 'opus', 'claude-opus-5-6')
  expect(row().providerSession?.model).toBe('opus')
  expect(resume({ agentArgs: '--model sonnet' }).launchCommand).toBe(
    `claude '--model' 'opus' '--resume' '${SESSION}'`
  )
  await modelSwitch('picker', null, 'claude-opus-5-6')
  expect(row().providerSession?.model).toBe('default')
})

it('keeps the running turn as it was', async () => {
  const { providerSession, ...turn } = row()
  await modelSwitch('command', 'sonnet', 'claude-sonnet-5-6')
  expect(row()).toEqual({ ...turn, providerSession: { ...providerSession, model: 'sonnet' } })
  await hook('Stop', { prompt_id: TURN })
  expect(row().state).toBe('done')
})

it('replays a second switch to a long-context model after an earlier resume', async () => {
  await modelSwitch('command', 'sonnet', 'claude-sonnet-5-6')
  const { launchConfig } = resume({
    agentArgs: '--model opus',
    agentCommand: "claude '--model' 'opus'"
  })
  await hook('SessionStart', { source: 'resume', model: 'claude-sonnet-5-6' })
  expect(row().providerSession?.model).toBeUndefined()
  await modelSwitch('command', 'claude-opus-4-6[1m]', 'claude-opus-4-6[1m]')
  expect(resume(launchConfig).launchCommand).toBe(
    `claude '--model' 'claude-opus-4-6[1m]' '--resume' '${SESSION}'`
  )
})

/** The resume of a custom agent whose Settings turn permission prompts off. */
const resumeBypassAgent = (paneKey = PANE) =>
  buildAgentResumeStartupPlan({
    agent: 'claude',
    platform: 'linux',
    cmdOverrides: {},
    customCliAgents: [
      {
        id: 'custom-agent:bypass',
        name: 'Bypass',
        command: 'claude',
        args: ['--dangerously-skip-permissions'],
        env: {},
        hookPreset: 'claude-hooks'
      }
    ],
    agentEnv: { ORCA_CUSTOM_CLI_AGENT_ID: 'custom-agent:bypass' },
    providerSession: server.getStatusSnapshotForPane(paneKey)[0]!.providerSession!
  })?.launchCommand

it('keeps permission prompts on over a resume that ran no turn', async () => {
  await hook('UserPromptSubmit', { prompt: 'ask first', permission_mode: 'default' })
  await hook('SessionStart', { source: 'resume' })
  expect(resumeBypassAgent()).toBe(`claude '--resume' '${SESSION}'`)

  await hook('UserPromptSubmit', { prompt: 'go', permission_mode: 'bypassPermissions' })
  await hook('SessionStart', { source: 'resume' })
  expect(row().providerSession?.permissionMode).toBeUndefined()
})

it.each(['its last row', 'the saved record'])(
  'keeps permission prompts on after a relay restart, from %s',
  (source) => {
    const connectionId = 'ssh-target'
    const relayHook = (relay: ReturnType<typeof createHookListenerState>, payload: object) => {
      const body = buildBody(
        { session_id: SESSION, ...payload },
        { paneKey: GOOD_PANE, tabId: 'tab-good' }
      )
      const event = normalizeHookPayload(relay, 'claude', body, 'production')!
      server.ingestRemote(buildRelayHookEnvelope(event, 'claude'), connectionId)
    }
    if (source === 'its last row') {
      const turn = { hook_event_name: 'UserPromptSubmit', prompt: 'ask', permission_mode: 'plan' }
      relayHook(createHookListenerState(), turn)
    } else {
      server.setTerminalPaneLifecycle({
        readSavedRecord: (paneKey) => ({
          paneKey,
          worktreeId: 'wt-1',
          agent: 'claude',
          providerSession: { key: 'session_id', id: SESSION, permissionMode: 'plan' },
          prompt: '',
          state: 'done',
          capturedAt: 1,
          updatedAt: 1
        }),
        ownsProcess: () => true,
        isStopping: () => false,
        isReversibleStop: () => false,
        isPlaced: () => true
      })
    }
    relayHook(createHookListenerState(), { hook_event_name: 'SessionStart', source: 'resume' })
    expect(resumeBypassAgent(GOOD_PANE)).toBe(`claude '--resume' '${SESSION}'`)
  }
)
