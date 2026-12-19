import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { AgentStatusSubscriptions } from '../../../agent-status-events/agent-status-subscriptions'
import { OWNER_RPC_CALLER_SCOPE } from '../../callers/rpc-caller-scope'
import type { RpcDispatchStreamingOptions } from '../../dispatch/dispatcher-stream-options'
import { RpcDispatcher } from '../../dispatcher'
import { AGENT_STATUS_EVENT_METHODS } from './agent-status-events'
import { mintServePtySessionId } from '../../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../shared/remote-runtime/cli-agent-caller-capability'

const owner = { callerScope: OWNER_RPC_CALLER_SCOPE, caller: { kind: 'local-cli' } } as const
const paired = {
  callerScope: { kind: 'runtime-paired', grants: [] },
  clientKind: 'runtime',
  pairedDeviceId: 'fixture-desktop',
  clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
} as const
const trueStatus = {
  type: 'agent.status.changed',
  payload: {
    workspaceId: 'repo::/workspace',
    terminalId: 'term_example',
    state: 'done',
    receivedAt: 17
  }
} as const

it('admits only owner-socket or paired CLI status reads and keeps subscriptions within the paired principal', async () => {
  const agentStatusEvents = new AgentStatusSubscriptions()
  const runtime = {
    getRuntimeId: () => 'fixture-runtime',
    agentStatusEvents
  } as unknown as OrcaRuntimeService
  const dispatcher = new RpcDispatcher({ runtime, methods: AGENT_STATUS_EVENT_METHODS })
  const call = (method: string, params: unknown, opts: RpcDispatchStreamingOptions) =>
    dispatcher.dispatch(
      { id: 'fixture', authToken: 'fixture-not-a-real-token', method, params },
      opts
    )
  const start = (opts: RpcDispatchStreamingOptions) => call('events.agentStatusStart', {}, opts)
  try {
    expect(await start(owner)).toMatchObject({
      ok: true,
      result: { subscriptionId: expect.any(String) }
    })
    const remote = await start(paired)
    expect(remote.ok).toBe(true)
    if (!remote.ok) {
      throw new Error(remote.error.message)
    }
    const { subscriptionId } = remote.result as { subscriptionId: string }
    agentStatusEvents.publish(trueStatus, 'repo::/workspace', null)
    expect(
      await call(
        'events.agentStatusRead',
        { subscriptionId },
        { ...paired, pairedDeviceId: 'other-desktop' }
      )
    ).toMatchObject({ ok: true, result: { kind: 'lost' } })
    expect(await call('events.agentStatusRead', { subscriptionId }, paired)).toMatchObject({
      ok: true,
      result: { kind: 'events', events: [trueStatus] }
    })
    const blocked: RpcDispatchStreamingOptions[] = [
      { ...owner, caller: { kind: 'desktop' } },
      { ...paired, clientCapabilities: [] },
      { ...paired, callerScope: { ...paired.callerScope, browser: true } },
      { ...paired, callerScope: { kind: 'mobile' }, clientKind: 'mobile' },
      {
        ...paired,
        callerScope: { kind: 'bot-share', botId: 'bot', accountId: 'teammate', workspaceTier: true }
      }
    ]
    for (const context of blocked) {
      expect(await start(context)).toMatchObject({ ok: false, error: { code: 'forbidden' } })
      expect(await call('events.agentStatusRead', { subscriptionId }, context)).toMatchObject({
        ok: false,
        error: { code: 'forbidden' }
      })
    }
  } finally {
    agentStatusEvents.clear()
  }
})

it('streams live title transitions, not terminal text, from a connected owner PTY', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'orca-title-event-test-'))
  setAppEnvironment({
    getPath: () => profile,
    getAppPath: () => profile,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  const runtime = new OrcaRuntimeService()
  const ptyId = mintServePtySessionId('repo::/workspace', 'title-events-fixture')
  runtime.onPtySpawned(ptyId, 'title-events-incarnation')
  const id = runtime.agentStatusEvents.start('local-cli', {})
  const controller = new AbortController()
  try {
    runtime.onPtyData(ptyId, '\x1b]0;✦ Gemini CLI\x07', 100)
    runtime.onPtyData(ptyId, '\x1b]0;✦ Gemini CLI\x07', 101)
    runtime.onPtyData(ptyId, '\x1b]0;✋ Gemini CLI\x07', 102)
    runtime.onPtyData(ptyId, '\x1b]0;fixture shell title\x07', 103)
    const timer = setTimeout(() => controller.abort(), 250)
    try {
      const result = await runtime.agentStatusEvents.read('local-cli', id, controller.signal)
      expect(result).toEqual({
        kind: 'events',
        events: ['working', 'blocked'].map((state) => ({
          type: 'agent.status.changed',
          payload: {
            workspaceId: 'repo::/workspace',
            state,
            receivedAt: expect.any(Number)
          }
        }))
      })
    } finally {
      clearTimeout(timer)
    }
  } finally {
    runtime.agentStatusEvents.clear()
    rmSync(profile, { recursive: true, force: true })
  }
})

it('streams contextual Jcode title transitions without treating shell or replay titles as agent activity', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'orca-jcode-title-event-test-'))
  setAppEnvironment({
    getPath: () => profile,
    getAppPath: () => profile,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  const runtime = new OrcaRuntimeService()
  const workspaceId = 'repo::/workspace'
  const jcodeWorkspaceId = 'repo::/jcode-workspace'
  const jcode = 'fixture-jcode'
  const replayed = 'fixture-replayed'
  const plain = 'fixture-shell'
  const program = 'fixture-program'
  const marker = mintServePtySessionId(workspaceId, 'jcode-control-fixture')
  const registerJcode = (ptyId: string, leafId: string) =>
    runtime.registerPty(ptyId, jcodeWorkspaceId, null, {
      tabId: 'fixture-tab',
      leafId,
      incarnationId: `${ptyId}-incarnation`,
      agentLaunchAuthority: { launchToken: 'fixture-jcode-token', launchAgent: 'jcode' }
    })
  const oscTitle = (title: string) => `\x1b]0;${title}\x07`
  const work = oscTitle('Fixture review · work ~2m05s')
  const idle = oscTitle('Fixture review · last ~2m05s')
  registerJcode(jcode, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
  registerJcode(replayed, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
  runtime.registerPty(plain, workspaceId)
  runtime.registerPty(program, workspaceId)
  runtime.onPtySpawned(marker, 'jcode-control-incarnation')
  const id = runtime.agentStatusEvents.start('local-cli', {})
  try {
    expect(runtime.getPaneTerminalAgent(jcode)).toBe('jcode')
    expect(runtime.getPaneTerminalAgent(plain)).toBeNull()
    runtime.seedHeadlessTerminal(replayed, work + idle)
    await runtime.serializeHiddenOutputRecoveryBuffer(replayed)
    runtime.onPtyData(plain, work + idle, 101)
    runtime.onPtyData(program, '\x1b]7501;state=working:app=pi\x07', 102)
    runtime.onPtyData(jcode, work + oscTitle('Fixture review · work ~2m06s') + idle, 103)
    // The generic live marker also ensures the red case reads a batch without waiting for a timeout.
    runtime.onPtyData(marker, oscTitle('✦ Gemini CLI'), 104)
    const result = await runtime.agentStatusEvents.read('local-cli', id)
    expect(result).toEqual({
      kind: 'events',
      events: [
        { workspaceId: jcodeWorkspaceId, state: 'working' },
        { workspaceId: jcodeWorkspaceId, state: 'waiting' },
        { workspaceId, state: 'working' }
      ].map((payload) => ({
        type: 'agent.status.changed',
        payload: { ...payload, receivedAt: expect.any(Number) }
      }))
    })
  } finally {
    runtime.agentStatusEvents.clear()
    rmSync(profile, { recursive: true, force: true })
  }
})
