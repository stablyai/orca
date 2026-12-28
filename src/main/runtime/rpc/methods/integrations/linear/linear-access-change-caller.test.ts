import { expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../../shared/remote-runtime/cli-agent-caller-capability'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { RpcDispatcher } from '../../../dispatcher'
import type { RpcDispatchStreamingOptions } from '../../../dispatch/dispatcher-stream-options'
import { LINEAR_METHODS } from './linear'
import { noClientBrowserPages } from '../../../testing/no-client-browser-pages.test-fixtures'

const paired = { kind: 'runtime-paired', grants: [] } as const
const person = [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
const writes = [
  ['linear.connect', { apiKey: 'lin_api_test' }],
  ['linear.disconnect', { workspaceId: 'ws-1' }],
  ['linear.selectWorkspace', { workspaceId: 'ws-1' }],
  // A test replaces the stored key on success and drops one the provider refuses.
  ['linear.testConnection', { workspaceId: 'ws-1' }]
] as const
// What each transport stamps; none of it comes from request params.
const refused: Record<string, RpcDispatchStreamingOptions> = {
  'the orca CLI over a pairing': {
    callerScope: paired,
    pairedDeviceId: 'desktop-1',
    clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
  },
  'the orca CLI over a pairing, also claiming a person': {
    callerScope: paired,
    pairedDeviceId: 'desktop-1',
    clientCapabilities: [...person, CLI_AGENT_CALLER_CLIENT_CAPABILITY]
  }
}
const allowed: Record<string, RpcDispatchStreamingOptions> = {
  // Paired apps from before the person claim (v1.4.266) send no capabilities at all.
  'an older paired desktop app that declares nothing': {
    callerScope: paired,
    pairedDeviceId: 'desktop-1'
  },
  'a person at a paired desktop app': {
    callerScope: paired,
    pairedDeviceId: 'desktop-1',
    clientCapabilities: person
  },
  "this host's own orca CLI": {}
}

it('refuses Linear access changes only from a CLI calling over a pairing', async () => {
  const runtime = {
    getRuntimeId: () => 'runtime-test',
    parts: { browser: noClientBrowserPages },
    linearConnect: vi.fn(async () => ({ ok: true })),
    linearDisconnect: vi.fn(async () => ({ ok: true })),
    linearSelectWorkspace: vi.fn(async () => ({ connected: true })),
    linearTestConnection: vi.fn(async () => ({ ok: true }))
  }
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher reads the runtime id; these handlers call only the stubbed methods.
    runtime: runtime as unknown as OrcaRuntimeService,
    methods: LINEAR_METHODS
  })
  const call = (method: string, params: unknown, options: RpcDispatchStreamingOptions) =>
    dispatcher.dispatch({ id: '1', authToken: 'test', method, params }, options)
  const stored = () =>
    runtime.linearConnect.mock.calls.length +
    runtime.linearDisconnect.mock.calls.length +
    runtime.linearSelectWorkspace.mock.calls.length +
    runtime.linearTestConnection.mock.calls.length

  for (const [who, options] of Object.entries(refused)) {
    for (const [method, params] of writes) {
      await expect(
        call(method, params, options),
        `${who} calling ${method}`
      ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    }
  }
  expect(stored()).toBe(0)

  for (const [who, options] of Object.entries(allowed)) {
    for (const [method, params] of writes) {
      await expect(
        call(method, params, options),
        `${who} calling ${method}`
      ).resolves.toMatchObject({ ok: true })
    }
  }
  // A phone's setup sheet may add access; its method allowlist carries no removal.
  await expect(
    call('linear.connect', writes[0][1], {
      callerScope: { kind: 'mobile' },
      pairedDeviceId: 'phone-1',
      clientKind: 'mobile'
    })
  ).resolves.toMatchObject({ ok: true })
  expect(stored()).toBe(13)
})

it('lets only a person at a paired app pick the Linear connection', async () => {
  const linearChooseConnection = vi.fn(async () => ({ connected: false, viewer: null }))
  const linearConnectViaClaude = vi.fn(async () => ({ ok: true }))
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher reads the runtime id; this handler calls only the stubbed method.
    runtime: {
      getRuntimeId: () => 'runtime-test',
      linearChooseConnection,
      linearConnectViaClaude,
      parts: { browser: noClientBrowserPages }
    } as unknown as OrcaRuntimeService,
    methods: LINEAR_METHODS
  })
  const call = (method: string, params: unknown, options: RpcDispatchStreamingOptions) =>
    dispatcher.dispatch({ id: '1', authToken: 'test', method, params }, options)
  const choices = [
    ['linear.chooseConnection', { choice: 'claude' }],
    ['linear.connect', { viaClaude: true }]
  ] as const
  const localCli = allowed["this host's own orca CLI"]
  const phone: RpcDispatchStreamingOptions = {
    callerScope: { kind: 'mobile' },
    pairedDeviceId: 'phone-1',
    clientKind: 'mobile'
  }
  for (const [who, options] of Object.entries({ ...refused, localCli, phone })) {
    for (const [method, params] of choices) {
      await expect(
        call(method, params, options),
        `${who} calling ${method}`
      ).resolves.toMatchObject({
        ok: false
      })
    }
  }
  expect(linearChooseConnection).not.toHaveBeenCalled()
  expect(linearConnectViaClaude).not.toHaveBeenCalled()
  for (const [method, params] of choices) {
    await expect(
      call(method, params, allowed['a person at a paired desktop app'])
    ).resolves.toMatchObject({ ok: true })
  }
})
