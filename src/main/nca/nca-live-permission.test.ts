import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { acpChatLaunchPolicy, acpLaunchPermission } from '../acp/launch/acp-launch-permission-modes'
import {
  AcpScriptedAgent,
  type FakeFrame
} from '../acp/process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../acp/process/testing/acp-scripted-connection.test-fixture'
import { acpStructuredAgentDefinition } from '../acp/session/acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from '../acp/session/acp-structured-session-adapter'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_SESSION,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { StructuredAgentRegistry } from '../native-chat/agent-session-wire/providers/structured-agent-registry'
import { StructuredAgentSessionAdapterRouter } from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { NCA_LAUNCH_SPEC as spec } from './nca-acp-launch-spec'

it('allows an interactive Ask session to change mode but keeps read-only launches capped', () => {
  const ask = acpChatLaunchPolicy(spec, 'ask', true)
  expect(ask.args).toEqual(['--permission-ceiling', 'full_access', '--permission-mode', 'default'])
  expect(acpLaunchPermission(ask.spec, false, 'ask').permissionModes).toEqual({
    ask: 'default',
    'full-access': 'full_access'
  })
  for (const mode of ['ask', 'full-access'] as const) {
    const limited = acpChatLaunchPolicy(spec, mode, false)
    expect(limited.args).toEqual(['--permission-mode', 'read_only'])
    expect(acpLaunchPermission(limited.spec, false, 'ask').permissionModes).toEqual({
      ask: 'read_only'
    })
  }
  expect(acpChatLaunchPolicy(spec, 'own', true).args).toEqual([])
  expect(acpChatLaunchPolicy(spec, 'full-access', true).args).toEqual([])
})

function modes(currentValue: string) {
  return [
    {
      id: 'mode',
      name: 'Mode',
      type: 'select',
      category: 'mode',
      currentValue,
      options: [
        { value: 'default', name: 'Ask' },
        { value: 'full_access', name: 'Full Access' }
      ]
    }
  ]
}

it('honors a confirmed mid-turn NCA switch for fresh commands only and revokes on downgrade', async () => {
  const agent = new AcpScriptedAgent()
  const sessionId = 'nca-test'
  agent.on('initialize', (request) =>
    agent.reply(request, { protocolVersion: 1, agentCapabilities: {} })
  )
  agent.on('session/new', (request) =>
    agent.reply(request, { sessionId, configOptions: modes('default') })
  )
  const confirm = Promise.withResolvers<FakeFrame>()
  agent.on('session/set_config_option', (request) => {
    const params = request.params
    if (
      params &&
      typeof params === 'object' &&
      'value' in params &&
      params.value === 'full_access'
    ) {
      confirm.resolve(request)
    } else {
      agent.reply(request, { configOptions: modes('default') })
    }
  })
  const started = Promise.withResolvers<FakeFrame>()
  agent.on('session/prompt', (request) => started.resolve(request))
  agent.on(
    'session/cancel',
    () => void started.promise.then((p) => agent.reply(p, { stopReason: 'cancelled' }))
  )
  let host: StructuredAgentSessionHost | undefined
  const launch = async () => ({
    spec,
    command: spec.command,
    prefixArgs: [],
    args: [],
    cwd: tmpdir(),
    env: {},
    envToDelete: [],
    fullAccess: false,
    resume: null
  })
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: launch,
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: 50,
    connect: (input, options) => new FakeAcpChild(input, options, agent),
    onDispatchSettledLate: (s) => host?.settleLateDispatch(s),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const agents = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: 'nca',
      agent: 'nca',
      providerHandle: undefined,
      accountHome: { variable: 'NCA_DATA_HOME', path: join(tmpdir(), 'test-nca') },
      options: { permissionMode: 'ask' }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host
  const pick = async (value: string) => {
    const fields = { key: 'permissionMode', value }
    const result = await rig.host.setOption(QUEUED_RIG_CALLER, {
      envelope: {
        sessionId: HOST_TEST_SESSION,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: 1,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.setOption',
          sessionId: HOST_TEST_SESSION,
          fields
        })
      },
      ...fields
    })
    expect(result.ok).toBe(true)
  }
  const command = (id: number, scope = 'once') =>
    agent.request(id, 'session/request_permission', {
      sessionId,
      toolCall: {
        toolCallId: `tool-${id}`,
        title: 'Allow running this command?',
        kind: 'execute',
        status: 'pending',
        rawInput: {
          action: 'shell.start.command',
          scope,
          authority: { text: 'test', truncated: false },
          scopeDetail: { text: 'test', truncated: false },
          facts: []
        }
      },
      options: [
        { optionId: 'approve', kind: 'allow_once', name: 'Allow once' },
        { optionId: 'reject', kind: 'reject_once', name: 'Reject' }
      ]
    })
  try {
    const turn = rig.send('test')
    await started.promise
    await pick('full-access')
    const change = await confirm.promise
    expect(adapter.runningPermissionMode(HOST_TEST_SESSION)).toBe('ask')
    const pending = vi.fn()
    void command(21).then(pending)
    agent.reply(change, { configOptions: modes('full_access') })
    await vi.waitFor(() =>
      expect(adapter.runningPermissionMode(HOST_TEST_SESSION)).toBe('full-access')
    )
    expect((await command(22)).result).toEqual({
      outcome: { outcome: 'selected', optionId: 'approve' }
    })
    expect(pending).not.toHaveBeenCalled()
    const permanent = vi.fn()
    void command(23, 'always').then(permanent)
    await pick('ask')
    await vi.waitFor(() => expect(adapter.runningPermissionMode(HOST_TEST_SESSION)).toBe('ask'))
    expect(permanent).not.toHaveBeenCalledWith(
      expect.objectContaining({ result: { outcome: { outcome: 'selected', optionId: 'approve' } } })
    )
    await turn.result
  } finally {
    await router.closeAll()
    await rig.dispose()
    agent.close()
  }
})
