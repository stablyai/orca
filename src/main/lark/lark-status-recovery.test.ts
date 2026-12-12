import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorLarkState } from '../../shared/connector-bot-lark-contract'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { RpcContext } from '../runtime/rpc/core'
import { BOT_LARK_METHODS } from '../runtime/rpc/methods/bots-lark'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { LarkStateStore } from './lark-state-store'

const APP_OLD = 'cli_a1b2c3d4e5f60011'
const APP_NEW = 'cli_a1b2c3d4e5f60022'
const SECRET_V1 = 'sec_northstar_v1'
const SECRET_V2 = 'sec_northstar_v2'
const SECRET_NEW_APP = 'sec_northstar_new_app'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

async function callMethod<T>(name: string, params: unknown, ctx: RpcContext): Promise<T> {
  const method = BOT_LARK_METHODS.find((m) => m.name === name)
  if (!method) {
    throw new Error(`Missing RPC method ${name}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dynamic RPC dispatch by name in test
  return (method.handler as (p: unknown, c: RpcContext) => Promise<T>)(params, ctx)
}

describe('Lark connector status recovery through real FakeLarkServer and RPC wiring', () => {
  let tmpDir: string
  let previousSecretStore: PropertyDescriptor | undefined
  let server: FakeLarkServer
  let store: LarkCredentialStore
  let stateStore: LarkStateStore
  let host: LarkHostService
  let bots: Bot[]
  let ctx: RpcContext
  const observedStates: string[] = []

  beforeEach(async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    observedStates.length = 0
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-lark-status-'))
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (plaintext) => Buffer.from(plaintext, 'utf-8'),
      decryptString: (ciphertext) => ciphertext.toString('utf-8')
    })

    server = new FakeLarkServer()
    server.wsClientConfig = {
      PingInterval: 30,
      ReconnectCount: -1,
      ReconnectInterval: 0.04,
      ReconnectNonce: 0.01
    }
    server.registerApp({
      appId: APP_OLD,
      appSecret: SECRET_V1,
      botOpenId: 'ou_bot_maya',
      botName: "Maya's agent",
      activateStatus: 2,
      chats: [{ chatId: 'oc_ops', name: 'Ops', members: [] }]
    })
    await server.start()

    store = new LarkCredentialStore(join(tmpDir, 'lark-apps.enc'))
    stateStore = new LarkStateStore(join(tmpDir, 'lark-state.json'))
    bots = [
      makeTestBot({
        id: 'bot-maya',
        name: "Maya's agent",
        larkApps: [
          {
            appId: APP_OLD,
            region: 'feishu',
            botName: "Maya's agent",
            tenantName: 'Northstar Labs',
            ownerOpenId: 'ou_owner_maya',
            ownerName: 'Maya Lin'
          }
        ],
        members: [
          { source: 'lark', id: 'ou_daniel', workspaceId: APP_OLD, name: 'Daniel Cho' },
          { source: 'slack', id: 'U_OTHER', workspaceId: 'T_OTHER', name: 'Other' }
        ]
      })
    ]
    await store.saveApp({
      appId: APP_OLD,
      appSecret: SECRET_V1,
      region: 'feishu',
      botId: 'bot-maya',
      botOpenId: 'ou_bot_maya',
      botName: "Maya's agent",
      tenantName: 'Northstar Labs',
      ownerOpenId: 'ou_owner_maya',
      ownerName: 'Maya Lin',
      groupMsgStatus: 'active'
    })

    host = new LarkHostService({
      userDataPath: tmpDir,
      credentialStore: store,
      stateStore,
      getBots: () => bots,
      seam: () => null,
      host: () => ({}),
      domainOverride: server.baseUrl,
      onStateChanged: () => {
        observedStates.push(host.wsManager.getConnectionState(APP_OLD))
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext carrying runtime.bots and runtime.larkHost
    ctx = {
      runtime: {
        larkHost: host,
        bots: {
          list: () => bots,
          update: async (id: string, updater: (saved: Bot) => Partial<Bot>) => {
            bots = bots.map((b) => (b.id === id ? { ...b, ...updater(b) } : b))
            return bots.find((b) => b.id === id)
          }
        }
      }
    } as unknown as RpcContext
  })

  afterEach(async () => {
    delete process.env.ORCA_TEST_LARK_CONNECTOR
    if (previousSecretStore) {
      Object.defineProperty(globalThis, SECRET_STORE_SLOT, previousSecretStore)
    } else {
      Reflect.deleteProperty(globalThis, SECRET_STORE_SLOT)
    }
    vi.restoreAllMocks()
    host.stop()
    await server.close()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  async function readApp(appId: string) {
    const res = await callMethod<{ ok: boolean; value?: ConnectorLarkState }>(
      'bots.lark.state',
      null,
      ctx
    )
    expect(res.ok).toBe(true)
    return res.value?.apps.find((a) => a.appId === appId)
  }

  it('transitions to failed on WS code 10003 and reconnects in place when credentials are updated (same or replaced appId)', async () => {
    await host.start()
    await server.waitForClient(APP_OLD)
    await vi.waitFor(async () => expect((await readApp(APP_OLD))?.wsState).toBe('connected'))

    // Simulate deleted app / invalid app_id (code 10003) on WS endpoint.
    server.endpointOverrides.push({ code: 10003, msg: 'invalid app_id' })
    server.forceDisconnect(APP_OLD)
    await vi.waitFor(async () => expect((await readApp(APP_OLD))?.wsState).toBe('failed'))

    // Invalid credentials during update fail cleanly and keep existing app untouched.
    const badUpdate = await callMethod<{ ok: boolean; value?: { status: string; error?: string } }>(
      'bots.lark.connectManual',
      {
        botId: 'bot-maya',
        region: 'feishu',
        appId: APP_OLD,
        appSecret: 'sec_wrong',
        replaceAppId: APP_OLD
      },
      ctx
    )
    expect(badUpdate).toEqual({
      ok: true,
      value: { status: 'auth_error', error: 'invalid_credentials' }
    })
    expect((await readApp(APP_OLD))?.wsState).toBe('failed')

    // Case 1: Rotated secret on the same appId reconnects while keeping owner, org, and members.
    server.registerApp({
      appId: APP_OLD,
      appSecret: SECRET_V2,
      botOpenId: 'ou_bot_maya',
      botName: "Maya's agent",
      activateStatus: 2,
      chats: [{ chatId: 'oc_ops', name: 'Ops', members: [] }]
    })
    const rotated = await callMethod<{ ok: boolean; value?: { status: string } }>(
      'bots.lark.connectManual',
      {
        botId: 'bot-maya',
        region: 'feishu',
        appId: APP_OLD,
        appSecret: SECRET_V2,
        replaceAppId: APP_OLD
      },
      ctx
    )
    expect(rotated).toMatchObject({ ok: true, value: { status: 'connected' } })
    await server.waitForClient(APP_OLD)
    await vi.waitFor(async () => expect((await readApp(APP_OLD))?.wsState).toBe('connected'))
    expect((await readApp(APP_OLD))?.ownerOpenId).toBe('ou_owner_maya')
    expect((await readApp(APP_OLD))?.tenantName).toBe('Northstar Labs')
    expect(bots[0]?.members.some((m) => m.source === 'lark' && m.workspaceId === APP_OLD)).toBe(
      true
    )

    // Case 2: Deleted app replaced with a new appId removes the old app & its app-scoped members and connects the new one.
    server.endpointOverrides.push({ code: 10003, msg: 'invalid app_id' })
    server.forceDisconnect(APP_OLD)
    await vi.waitFor(async () => expect((await readApp(APP_OLD))?.wsState).toBe('failed'))

    server.registerApp({
      appId: APP_NEW,
      appSecret: SECRET_NEW_APP,
      botOpenId: 'ou_bot_maya_new',
      botName: "Maya's agent",
      activateStatus: 2,
      chats: [{ chatId: 'oc_ops', name: 'Ops', members: [] }]
    })
    const replaced = await callMethod<{ ok: boolean; value?: { status: string } }>(
      'bots.lark.connectManual',
      {
        botId: 'bot-maya',
        region: 'feishu',
        appId: APP_NEW,
        appSecret: SECRET_NEW_APP,
        replaceAppId: APP_OLD
      },
      ctx
    )
    expect(replaced.ok).toBe(true)
    await server.waitForClient(APP_NEW)
    await vi.waitFor(async () => expect((await readApp(APP_NEW))?.wsState).toBe('connected'))
    expect(await readApp(APP_OLD)).toBeUndefined()
    expect(await store.getApp(APP_OLD)).toBeNull()
    expect(bots[0]?.larkApps?.map((a) => a.appId)).toEqual([APP_NEW])
    expect(bots[0]?.members).toEqual([
      { source: 'slack', id: 'U_OTHER', workspaceId: 'T_OTHER', name: 'Other' }
    ])
  })

  it('shows reconnecting on network failure after connect and clears on reconnect without flashing on first connect', async () => {
    await host.start()
    await server.waitForClient(APP_OLD)
    await vi.waitFor(async () => expect((await readApp(APP_OLD))?.wsState).toBe('connected'))
    // First normal connect must never emit reconnecting.
    expect(observedStates).not.toContain('reconnecting')

    // Simulate network failure after connect: repeated 503s keep wsState in 'reconnecting'.
    server.endpointOverrides.push({ httpStatus: 503 }, { httpStatus: 503 }, { httpStatus: 503 })
    server.forceDisconnect(APP_OLD)
    await vi.waitFor(async () => expect((await readApp(APP_OLD))?.wsState).toBe('reconnecting'))

    // Once the endpoint recovers, wsState returns to 'connected'.
    await vi.waitFor(async () => expect((await readApp(APP_OLD))?.wsState).toBe('connected'), {
      timeout: 3_000
    })
    expect(server.connectCounts.get(APP_OLD)).toBeGreaterThanOrEqual(2)
  })

  it('transitions to reconnecting when startup connect hits a network outage and clears once online', async () => {
    // Before first discovery, LarkWsClient uses the 30s default nonce; pin random to 0 so retry runs promptly.
    vi.spyOn(Math, 'random').mockReturnValue(0)
    server.endpointOverrides.push({ httpStatus: 503 })
    await host.start()
    await vi.waitFor(async () => expect((await readApp(APP_OLD))?.wsState).toBe('connected'), {
      timeout: 3_000
    })
    expect(observedStates).toContain('reconnecting')
    expect(observedStates.at(-1)).toBe('connected')
  })
})
