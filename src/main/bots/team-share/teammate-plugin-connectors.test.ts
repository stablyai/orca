import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { withInMemorySessions } from '../../runtime/construction/test-context/in-memory-session-store-fixture'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { loadAllRpcMethods } from '../../runtime/rpc/methods/rpc-method-registry'
import { botShareCallerScopeOf } from '../../runtime/rpc/server/pairing/device-principal'
import { makeTestBot } from '../core/bot.test-fixture'
import { botShareScopedView } from './bot-share-scoped-view'
import { closeBotsDbStores } from '../db-worker/bots-db-worker-entry'
import { runBotsDbWorkerInProcess } from '../work/bot-work-worker.test-fixture'

vi.hoisted(() => {
  process.env.ORCA_CHAT_APP_PLUGINS = '1'
})
const ALL_RPC_METHODS = await loadAllRpcMethods()

const AGENT = makeTestBot({
  id: 'bot-shared',
  pluginAccounts: [{ id: 'shared', pluginKey: 'acme.my-app', appName: 'My App' }]
})
const OTHER = makeTestBot({ id: 'owners-other-agent' })
const TEAMMATE = botShareCallerScopeOf(
  {
    deviceId: 'share-device',
    scope: 'runtime',
    devicePublicKeyB64: '',
    pairedAt: 1,
    botId: AGENT.id,
    accountId: 'acct-mate'
  },
  [BOTS_SHARE_WORKSPACES_CAPABILITY],
  'full'
)

let runtime: OrcaRuntimeService
let dispatcher: RpcDispatcher

/** A partial fake: only the fields the code under test reads. */
function fake<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fake carries only the fields the code under test reads.
  return value as T
}

beforeEach(() => {
  runBotsDbWorkerInProcess()
  runtime = new OrcaRuntimeService(
    fake(withInMemorySessions({ getBots: () => [AGENT, OTHER], getSettings: () => ({}) }))
  )
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([AGENT, OTHER])
  dispatcher = new RpcDispatcher({ runtime, methods: ALL_RPC_METHODS })
})
afterEach(() => {
  closeBotsDbStores()
  vi.restoreAllMocks()
})

async function call(method: string, params: unknown): Promise<unknown> {
  const response = await dispatcher.dispatch(
    { id: 'r', authToken: '', method, params },
    {
      callerScope: TEAMMATE,
      pairedDeviceId: 'share-device',
      clientKind: 'runtime',
      caller: { kind: 'paired-device', deviceId: 'share-device' }
    }
  )
  if (!response.ok) {
    throw new Error(`${method}: ${response.error.message}`)
  }
  return response.result
}

async function refusalOf(method: string, params: unknown): Promise<string | null> {
  const response = await dispatcher.dispatch(
    { id: 'r', authToken: '', method, params },
    {
      callerScope: TEAMMATE,
      pairedDeviceId: 'share-device',
      clientKind: 'runtime',
      caller: { kind: 'paired-device', deviceId: 'share-device' }
    }
  )
  const refused =
    !response.ok &&
    (response.error.code === 'forbidden' || response.error.message === 'method_not_found')
  return refused ? 'refused' : null
}

it('gives a teammate the plugin accounts of the shared agent alone, without the plugin’s words', async () => {
  const account = (id: string, botId: string) => ({
    id,
    botId,
    state: 'blocked',
    text: 'SECRET words of the plugin',
    owner: { id: '9', name: 'Maya' }
  })
  const connectListed = vi.fn(async () => ({
    status: 'refused',
    reason: 'signed-out',
    message: 'SECRET words of the plugin'
  }))
  const disconnectListed = vi.fn(async () => undefined)
  const host = {
    accounts: () => [account('shared', AGENT.id), account('other', OTHER.id)],
    connectListed,
    disconnectListed
  }
  runtime.parts.bots.chatAppHostLifecycle = fake({
    ensureStarted: async () => ({ status: 'ready', host }),
    signIns: { begin: () => null }
  })
  onTestFinished(() => void (runtime.parts.bots.chatAppHostLifecycle = null))
  expect(await call('bots.plugin.state', null)).toEqual({
    ok: true,
    value: {
      apps: [],
      accounts: [
        { id: 'shared', botId: AGENT.id, state: 'blocked', owner: { id: '9', name: 'Maya' } }
      ]
    }
  })
  const login = { pluginKey: 'acme.my-app', app: 'my-app', login: { token: 't' } }
  expect(await call('bots.plugin.connect', { botId: AGENT.id, ...login })).toEqual({
    ok: true,
    value: { status: 'refused', reason: 'signed-out' }
  })
  const theirs = { botId: OTHER.id, accountId: 'other' }
  for (const [method, params] of [
    ['bots.plugin.connect', { botId: OTHER.id, ...login }],
    ['bots.plugin.claimState', theirs],
    ['bots.plugin.retry', theirs],
    ['bots.plugin.signIn', { botId: OTHER.id, signIn: 'their-window' }],
    ['bots.plugin.stopSignIn', { botId: OTHER.id, signIn: 'their-window' }],
    ['bots.plugin.disconnect', theirs]
  ] as const) {
    expect([method, await refusalOf(method, params)]).toEqual([method, 'refused'])
  }
  expect(connectListed).toHaveBeenCalledTimes(1)
  expect(disconnectListed).not.toHaveBeenCalled()
})

it('tells a Member of the team nothing of the plugins on the owner’s computer', () => {
  const app = { pluginKey: 'acme.my-app', app: 'my-app', name: 'My App', fields: [] }
  const shared = { id: 'shared', botId: AGENT.id, state: 'connected' as const }
  const seenBy = (member: boolean) =>
    botShareScopedView({
      runtime,
      callerScope: { ...TEAMMATE, ...(member ? { member } : {}) }
    })?.['bots.plugin.state']({ apps: [app], accounts: [shared] })
  expect(seenBy(true)).toEqual({ apps: [], accounts: [shared] })
  expect(seenBy(false)).toEqual({ apps: [app], accounts: [shared] })
})
