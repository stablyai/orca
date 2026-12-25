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
import { larkChatActions } from './lark-actions'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { LarkStateStore } from './lark-state-store'

const APP_OLD = 'cli_a1b2c3d4e5f60011'
const APP_NEW = 'cli_a1b2c3d4e5f60022'
const SECRET_V1 = 'sec_northstar_v1'
const SECRET_V2 = 'sec_northstar_v2'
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

  function buildHost(failedRestartDelayMs = 120_000): LarkHostService {
    host?.stop()
    const next = new LarkHostService({
      userDataPath: tmpDir,
      credentialStore: store,
      stateStore,
      getBots: () => bots,
      seam: () => null,
      host: () => ({}),
      domainOverride: server.baseUrl,
      failedRestartDelayMs,
      onStateChanged: () => {
        observedStates.push(next.wsManager.getConnectionState(APP_OLD))
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext carrying runtime.bots and runtime.larkHost
    ctx = {
      runtime: {
        larkHost: next,
        bots: {
          list: () => bots,
          update: async (id: string, updater: (saved: Bot) => Partial<Bot>) => {
            bots = bots.map((b) => (b.id === id ? { ...b, ...updater(b) } : b))
            return bots.find((b) => b.id === id)
          }
        }
      }
    } as unknown as RpcContext
    host = next
    return next
  }

  beforeEach(async () => {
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

    buildHost()
  })

  afterEach(async () => {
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

  it('is not connected in `orca bot connectors` only when the credentials are rejected, and says when it can only send', async () => {
    const link = () => larkChatActions.capabilities(bots[0]!, ctx.runtime)
    const until = (state: string) =>
      vi.waitFor(async () => expect((await readApp(APP_OLD))?.wsState).toBe(state))
    const reconnect = async () => {
      await host.connectApp((await store.getApp(APP_OLD))!)
      await until('connected')
    }
    await host.start()
    await until('connected')
    const healthy = await link()
    expect(healthy).toMatchObject({ available: true })

    // One failed read of the saved credentials says nothing about the live connection.
    vi.spyOn(store, 'getAppsForBot').mockRejectedValueOnce(new Error('EACCES'))
    expect(await link()).toMatchObject({ available: true })
    expect(await link()).toEqual(healthy)

    // Refused until cleared, so the link cannot reconnect before it is read.
    server.endpointOverrides.push(...Array.from({ length: 1_000 }, () => ({ httpStatus: 500 })))
    server.forceDisconnect(APP_OLD)
    await until('reconnecting')
    expect(await link()).toEqual(healthy)
    server.endpointOverrides.length = 0
    await until('connected')

    server.endpointOverrides.push({ code: 1, msg: 'system busy' })
    server.forceDisconnect(APP_OLD)
    await until('failed')
    expect(await link()).toEqual({
      ...healthy,
      restrictions: [
        ...(healthy?.restrictions ?? []),
        'Feishu messages from Northstar Labs do not arrive right now; Orca keeps retrying. Sending may still work.'
      ]
    })
    await reconnect()

    server.endpointOverrides.push({ code: 1000040345, msg: 'app secret invalid' })
    server.forceDisconnect(APP_OLD)
    await until('failed')
    expect(await link()).toMatchObject({
      available: false,
      unavailableReason:
        'Feishu rejected the saved credentials for Northstar Labs. Ask your owner to update them under Connectors → Feishu.'
    })
    await reconnect()
    expect(await link()).toEqual(healthy)
  })

  it('classifies WS auth errors (1000040345) vs non-auth failures (code 1), refuses App ID/region changes on update, and reconnects on secret rotation', async () => {
    await host.start()
    await server.waitForClient(APP_OLD)
    await vi.waitFor(async () => expect((await readApp(APP_OLD))?.wsState).toBe('connected'))

    // Non-credential failure (code 1 system busy) must record wsFailureReason: 'other', not 'auth_error'.
    server.endpointOverrides.push({ code: 1, msg: 'system busy' })
    server.forceDisconnect(APP_OLD)
    await vi.waitFor(async () => expect((await readApp(APP_OLD))?.wsState).toBe('failed'))
    expect((await readApp(APP_OLD))?.wsFailureReason).toBe('other')

    // Explicit reconnect then auth rejection (code 1000040345) records wsFailureReason: 'auth_error'.
    await host.connectApp((await store.getApp(APP_OLD))!)
    await server.waitForClient(APP_OLD)
    await vi.waitFor(async () => expect((await readApp(APP_OLD))?.wsState).toBe('connected'))

    server.endpointOverrides.push({ code: 1000040345, msg: 'app_id or app_secret is invalid' })
    server.forceDisconnect(APP_OLD)
    await vi.waitFor(async () => expect((await readApp(APP_OLD))?.wsState).toBe('failed'))
    expect((await readApp(APP_OLD))?.wsFailureReason).toBe('auth_error')

    // Host refuses App ID change and region change on update without touching existing credentials or members.
    expect(
      await callMethod(
        'bots.lark.connectManual',
        {
          botId: 'bot-maya',
          region: 'feishu',
          appId: APP_NEW,
          appSecret: SECRET_V2,
          replaceAppId: APP_OLD
        },
        ctx
      )
    ).toEqual({ ok: false, error: 'app_id_mismatch' })
    expect(
      await callMethod(
        'bots.lark.connectManual',
        {
          botId: 'bot-maya',
          region: 'lark',
          appId: APP_OLD,
          appSecret: SECRET_V2,
          replaceAppId: APP_OLD
        },
        ctx
      )
    ).toEqual({ ok: false, error: 'region_mismatch' })
    expect(bots[0]?.larkApps?.map((a) => a.appId)).toEqual([APP_OLD])
    expect(bots[0]?.members.some((m) => m.source === 'lark' && m.workspaceId === APP_OLD)).toBe(
      true
    )

    // Invalid secret fails cleanly and keeps existing app untouched.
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

    // Rotated secret on the same appId reconnects while keeping owner, org, and members.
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
    expect((await readApp(APP_OLD))?.wsFailureReason).toBeUndefined()
    expect((await readApp(APP_OLD))?.ownerOpenId).toBe('ou_owner_maya')
    expect((await readApp(APP_OLD))?.tenantName).toBe('Northstar Labs')
    expect(bots[0]?.members.some((m) => m.source === 'lark' && m.workspaceId === APP_OLD)).toBe(
      true
    )
  })

  it('keeps failed state without blinking connecting during automatic failure retries until a retry connects', async () => {
    buildHost(40)
    // Call 1 fails -> failed; call 2 (auto-retry) fails -> stays failed; call 3 (auto-retry) connects.
    server.endpointOverrides.push(
      { code: 1000040345, msg: 'app_id or app_secret is invalid' },
      { code: 1000040345, msg: 'app_id or app_secret is invalid' }
    )
    await host.start()
    await vi.waitFor(() => expect(server.endpointCalls.length).toBeGreaterThanOrEqual(3), {
      timeout: 3_000
    })
    await vi.waitFor(async () => expect((await readApp(APP_OLD))?.wsState).toBe('connected'), {
      timeout: 3_000
    })

    // Only the initial startup emits 'connecting'; auto-retries stay 'failed' until connect succeeds.
    expect(observedStates).toEqual(['connecting', 'failed', 'failed', 'connected'])
    expect((await readApp(APP_OLD))?.wsFailureReason).toBeUndefined()
  })

  it('shows reconnecting on network failure after connect and clears on reconnect without flashing on first connect', async () => {
    await host.start()
    await server.waitForClient(APP_OLD)
    await vi.waitFor(async () => expect((await readApp(APP_OLD))?.wsState).toBe('connected'))
    expect(observedStates).not.toContain('reconnecting')

    server.endpointOverrides.push({ httpStatus: 503 }, { httpStatus: 503 }, { httpStatus: 503 })
    server.forceDisconnect(APP_OLD)
    await vi.waitFor(async () => expect((await readApp(APP_OLD))?.wsState).toBe('reconnecting'))

    await vi.waitFor(async () => expect((await readApp(APP_OLD))?.wsState).toBe('connected'), {
      timeout: 3_000
    })
    expect(server.connectCounts.get(APP_OLD)).toBeGreaterThanOrEqual(2)
  })

  it('transitions to reconnecting when startup connect hits a network outage and clears once online', async () => {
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
