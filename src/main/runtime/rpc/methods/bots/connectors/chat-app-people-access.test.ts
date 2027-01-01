// Who may read a chat app's people: the owner's phone, never a teammate; and iMessage setup stays on the Mac.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import type { RpcCallerIdentity } from '../../../callers/rpc-caller-identity'
import type { RpcCallerScope } from '../../../callers/rpc-caller-scope'
import { RpcDispatcher } from '../../../dispatcher'
import { botShareCallerScopeOf } from '../../../server/pairing/device-principal'
import { loadAllRpcMethods } from '../../rpc-method-registry'
import { withInMemorySessions } from '../../../../construction/test-context/in-memory-session-store-fixture'

import { bindChatAppPlugins } from '../../../../../plugins/chat-apps/chat-app-plugin-slot'
import type { PluginService } from '../../../../../plugins/plugin-service'
import type { PluginPanelRequest } from '../../../../../plugins/panels/plugin-panel-bridge'
import { PluginHostCallError } from '../../../../../plugins/workers/host-api/plugin-host-call-scope'

vi.hoisted(() => {
  Reflect.set(globalThis, 'ORCA_CHAT_APP_PLUGINS', 'main')
})

const ALL_RPC_METHODS = await loadAllRpcMethods()

const PEOPLE_CALLS: [method: string, params: unknown][] = [
  ['bots.discord.people', { guildId: '100000000000000001', query: '' }],
  ['bots.telegram.people', { telegramBotId: '7000000001', query: '' }],
  ['bots.plugin.people', { botId: 'bot-1', accountId: 'acme.my-app/my-app//scout', query: '' }],
  ['bots.lark.people', { appId: 'cli_00000000000000aa', query: '' }],
  ['bots.imessage.setup', { action: 'state' }],
  ['bots.resultPlaces', { botId: 'bot-1' }]
]
const card = { botId: 'bot-1', status: 'connected', address: 'maya@example.com', generation: 'g' }
const host = { card: vi.fn(async () => card), manage: vi.fn(), setup: vi.fn() }

let dispatcher: RpcDispatcher

beforeEach(() => {
  vi.clearAllMocks()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission and these handlers read no more of the store.
  const store = withInMemorySessions({
    getBots: () => [],
    getSettings: () => ({})
  }) as unknown as ConstructorParameters<typeof OrcaRuntimeService>[0]
  const runtime = new OrcaRuntimeService(store)
  Object.assign(runtime.parts.bots, { imessageHost: host })
  dispatcher = new RpcDispatcher({ runtime, methods: ALL_RPC_METHODS })
})

const callFrom = (
  callerScope: RpcCallerScope,
  method: string,
  params: unknown,
  signal?: AbortSignal
) =>
  dispatcher.dispatch(
    { id: 'r', authToken: '', method, params },
    {
      callerScope,
      signal,
      pairedDeviceId: 'device',
      clientKind: callerScope.kind === 'mobile' ? 'mobile' : 'runtime',
      caller: { kind: 'paired-device', deviceId: 'device' }
    }
  )

it('refuses a phone everything about iMessage but its state', async () => {
  const setup = async (params: object) => {
    const answer = await callFrom({ kind: 'mobile' }, 'bots.imessage.setup', params)
    return answer.ok ? answer.result : answer.error
  }
  const bot = { botId: 'bot-1' }
  for (const action of [
    { ...bot, action: 'check' },
    { ...bot, action: 'allow' },
    { ...bot, action: 'connect', login: 'maya@example.com' },
    { ...bot, action: 'poll', token: 't' },
    { ...bot, action: 'cancel', token: 't' },
    { ...bot, action: 'disconnect' },
    { ...bot, action: 'manage', generation: 'g', operation: 'remove' }
  ]) {
    expect(await setup(action)).toEqual({ ok: true, value: { step: 'local' } })
  }
  expect(host.setup).not.toHaveBeenCalled()
  expect(host.manage).not.toHaveBeenCalled()
  expect(await setup({ action: 'state' })).toEqual({
    ok: true,
    value: { botId: 'bot-1', status: 'connected' }
  })
})

it('still refuses a teammate the people of the owner’s chat apps', async () => {
  const device = {
    deviceId: 'device',
    scope: 'runtime' as const,
    devicePublicKeyB64: '',
    pairedAt: 1,
    botId: 'bot-1',
    accountId: 'acct-mate'
  }
  for (const capabilities of [[], [BOTS_SHARE_WORKSPACES_CAPABILITY]]) {
    const teammate = botShareCallerScopeOf(device, capabilities, 'full')
    for (const [method, params] of PEOPLE_CALLS) {
      expect(await callFrom(teammate, method, params), method).toMatchObject({
        ok: false,
        error: { message: `Method '${method}' is not available to a shared agent's teammates` }
      })
    }
  }
})

it('lists the private channels a bot is in to a person, never to an agent on the computer', async () => {
  const list = async (caller: RpcCallerIdentity) => {
    const request = { id: 'r', authToken: '', method: 'bots.resultPlaces', params: { botId: 'b' } }
    const answer = await dispatcher.dispatch(request, { caller })
    return answer.ok ? null : answer.error.message
  }
  const phone = { kind: 'paired-device', deviceId: 'device' } as const
  for (const agent of [{ kind: 'local-cli' }, { ...phone, agent: true }] as const) {
    expect(await list(agent)).toContain("Only the bot's owner can list")
  }
  for (const person of [{ kind: 'desktop' }, phone] as const) {
    expect(await list(person)).toBe('bot_not_found')
  }
})

afterEach(() => bindChatAppPlugins(null))

it('restricts connector worker requests to private callers and declared connector panels', async () => {
  let entered = Promise.withResolvers<AbortSignal | undefined>()
  const plugin = { manifest: { contributes: { chatApps: [{ connectorPanelId: 'details' }] } } }
  const service = {
    onChanged: () => () => {},
    findApprovedPlugin: (key: string) => (key === 'acme.my-app' ? plugin : null),
    panelBridge: {
      request: async ({ caller, name, input, signal }: PluginPanelRequest) => {
        if (name === 'wait') {
          entered.resolve(signal)
          // Worker startup can remain pending after the caller has gone away.
          return new Promise<string>(() => {})
        }
        if (name !== 'read') {
          throw new PluginHostCallError('unknown_method', 'No handler for this request')
        }
        return { caller, input }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the service boundary is replaced.
  bindChatAppPlugins(service as unknown as PluginService)
  const method = 'bots.plugin.panelRequest'
  const params = {
    pluginKey: 'acme.my-app',
    contributionId: 'details',
    callerId: 'demo_panel01',
    name: 'read'
  }
  const owner = (change: object = {}) =>
    callFrom({ kind: 'owner' }, method, { ...params, ...change })
  expect(await owner()).toMatchObject({
    ok: true,
    result: {
      ok: true,
      value: {
        output: {
          caller: { id: 'demo_panel01', surface: 'panel', contributionId: 'details' },
          input: null
        }
      }
    }
  })
  const controller = new AbortController()
  const pending = callFrom(
    { kind: 'owner' },
    method,
    { ...params, name: 'wait' },
    controller.signal
  )
  const cancelledSignal = await entered.promise
  controller.abort()
  expect(await pending).toMatchObject({ ok: true, result: { ok: false, code: 'cancelled' } })
  expect(cancelledSignal?.aborted).toBe(true)
  vi.useFakeTimers()
  try {
    entered = Promise.withResolvers<AbortSignal | undefined>()
    const expired = owner({ name: 'wait', timeoutMs: 1 })
    const deadlineSignal = await entered.promise
    await vi.advanceTimersByTimeAsync(1)
    expect(await expired).toMatchObject({ ok: true, result: { ok: false, code: 'timeout' } })
    expect(deadlineSignal?.aborted).toBe(true)
  } finally {
    vi.useRealTimers()
  }
  expect(await owner({ name: 'absent' })).toMatchObject({
    ok: true,
    result: { ok: false, code: 'unknown_method', error: 'No handler for this request' }
  })
  expect(await owner({ contributionId: 'sidebar' })).toMatchObject({
    ok: true,
    result: { ok: false, code: 'unavailable' }
  })
  expect(await owner({ timeoutMs: 0 })).toMatchObject({
    ok: false,
    error: { code: 'invalid_argument' }
  })
  expect(await owner({ callerId: 'not a session' })).toMatchObject({
    ok: false,
    error: { code: 'invalid_argument' }
  })
  for (const scope of [
    { kind: 'mobile' },
    { kind: 'bot-share', botId: 'bot-1', accountId: 'mate', workspaceTier: true }
  ] as const) {
    expect(await callFrom(scope, method, params)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })
  }
})
