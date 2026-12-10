import { afterEach, expect, it, vi } from 'vitest'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import {
  registerPluginChatOpen,
  unregisterPluginChatOpen
} from '../../../plugins/view/plugin-chat-open-admission'
import { OrcaRuntimeService } from '../../orca-runtime'
import { DESKTOP_RPC_CALLER } from '../callers/rpc-caller-identity'
import type { RpcDispatchStreamingOptions } from './dispatcher-stream-options'
import { RpcDispatcher } from '../dispatcher'
import { STRUCTURED_AGENT_SESSION_REVEAL_METHODS } from '../methods/structured-sessions/conversation/structured-agent-session-reveal'
import { botShareCallerScopeOf, callerScopeOf } from '../server/pairing/device-principal'
import type { BotShareDevice } from '../server/pairing/bot-share-device-store'

const SESSION_ID = 'synthetic-session'
const PLUGIN_REQUEST_ID = '7575d62f-5056-4d2d-9410-0603c179fa2f'
const PAIRED_PARAMS = {
  sessionId: SESSION_ID,
  viewOnlyWorkspaceId: 'fixture-workspace',
  navigation: 'caller'
} as const
const SHARED_DEVICE: BotShareDevice = {
  scope: 'runtime',
  deviceId: 'shared-device',
  accountId: 'synthetic-account',
  botId: 'synthetic-bot',
  pairedAt: 0,
  devicePublicKeyB64: ''
}

function fixture() {
  const runtime = new OrcaRuntimeService()
  const openLedger = vi
    .spyOn(runtime, 'openAgentSessionRecordStore')
    .mockRejectedValue(new Error('synthetic ledger boundary'))
  const installHost = vi
    .spyOn(runtime, 'ensureStructuredAgentSessionHost')
    .mockRejectedValue(new Error('synthetic host boundary'))
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: STRUCTURED_AGENT_SESSION_REVEAL_METHODS
  })
  const dispatch = (method: string, params: unknown, options: RpcDispatchStreamingOptions) =>
    dispatcher.dispatch(
      { id: 'fixture-call', authToken: '', method, params },
      {
        clientKind: 'runtime',
        clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY],
        ...options
      }
    )
  return { runtime, dispatch, openLedger, installHost }
}

afterEach(() => unregisterPluginChatOpen(PLUGIN_REQUEST_ID))

it.each([
  { tier: 'chat', capabilities: [] },
  { tier: 'workspace', capabilities: [BOTS_SHARE_WORKSPACES_CAPABILITY] }
])(
  'stops a $tier share at admission before opening a ledger or installing a journal host',
  async ({ capabilities }) => {
    const { dispatch, openLedger, installHost } = fixture()
    const options = {
      callerScope: botShareCallerScopeOf(SHARED_DEVICE, capabilities),
      pairedDeviceId: SHARED_DEVICE.deviceId
    }
    try {
      for (const method of ['agentSession.checkScopedReveal', 'agentSession.reveal']) {
        expect(await dispatch(method, PAIRED_PARAMS, options)).toMatchObject({
          ok: false,
          error: { code: 'forbidden' }
        })
      }
    } finally {
      expect(openLedger).not.toHaveBeenCalled()
      expect(installHost).not.toHaveBeenCalled()
    }
  }
)

it.each(['agentSession.checkScopedReveal', 'agentSession.reveal'])(
  'fails closed at the %s handler with incomplete or shared paired authority',
  async (methodName) => {
    const { runtime, openLedger, installHost } = fixture()
    const method = STRUCTURED_AGENT_SESSION_REVEAL_METHODS.find(({ name }) => name === methodName)!
    try {
      for (const callerScope of [
        undefined,
        { kind: 'runtime-paired', grants: [], browser: true } as const,
        botShareCallerScopeOf(SHARED_DEVICE, [BOTS_SHARE_WORKSPACES_CAPABILITY])
      ]) {
        await expect(
          method.handler(PAIRED_PARAMS, {
            runtime,
            caller: { kind: 'paired-device', deviceId: SHARED_DEVICE.deviceId },
            callerScope
          })
        ).rejects.toThrow(/^forbidden$/)
      }
    } finally {
      expect(openLedger).not.toHaveBeenCalled()
      expect(installHost).not.toHaveBeenCalled()
    }
  }
)

it("preserves the workspace tier's ordinary caller reveal", async () => {
  const { dispatch } = fixture()
  const { sessionId, navigation } = PAIRED_PARAMS
  expect(
    await dispatch(
      'agentSession.reveal',
      { sessionId, navigation },
      {
        callerScope: botShareCallerScopeOf(SHARED_DEVICE, [BOTS_SHARE_WORKSPACES_CAPABILITY]),
        pairedDeviceId: SHARED_DEVICE.deviceId
      }
    )
  ).toMatchObject({ ok: false, error: { message: 'synthetic host boundary' } })
})

it('keeps local recovery bound to a live plugin request and admits a fully paired desktop', async () => {
  const { dispatch, openLedger } = fixture()
  let approved = true
  registerPluginChatOpen(
    PLUGIN_REQUEST_ID,
    {
      workspaceId: PAIRED_PARAMS.viewOnlyWorkspaceId,
      orcaSessionId: SESSION_ID,
      restore: true
    },
    {
      assertActive: () => {
        if (!approved) {
          throw new Error('fixture revoked')
        }
      }
    }
  )
  const params = {
    sessionId: SESSION_ID,
    viewOnlyWorkspaceId: PAIRED_PARAMS.viewOnlyWorkspaceId,
    localPluginChatOpenRequestId: PLUGIN_REQUEST_ID
  }
  const method = 'agentSession.checkScopedReveal'
  const desktop = { caller: DESKTOP_RPC_CALLER }
  expect(await dispatch(method, params, desktop)).toMatchObject({
    ok: false,
    error: { message: 'synthetic ledger boundary' }
  })
  openLedger.mockClear()
  expect(
    await dispatch(method, { ...params, sessionId: 'different-session' }, desktop)
  ).toMatchObject({
    ok: false,
    error: { message: 'forbidden' }
  })
  approved = false
  expect(await dispatch(method, params, desktop)).toMatchObject({
    ok: false,
    error: { message: 'forbidden' }
  })
  unregisterPluginChatOpen(PLUGIN_REQUEST_ID)
  expect(await dispatch(method, params, desktop)).toMatchObject({
    ok: false,
    error: { message: 'forbidden' }
  })
  expect(openLedger).not.toHaveBeenCalled()
  const device = {
    scope: 'runtime',
    deviceId: 'fixture-desktop',
    name: 'Fixture Desktop',
    pairedAt: 0,
    lastSeenAt: 0
  } as const
  expect(
    await dispatch(method, PAIRED_PARAMS, {
      callerScope: callerScopeOf(device),
      pairedDeviceId: device.deviceId
    })
  ).toMatchObject({
    ok: false,
    error: { message: 'synthetic ledger boundary' }
  })
})
