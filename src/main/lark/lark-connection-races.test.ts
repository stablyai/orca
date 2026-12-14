import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { LarkBridge } from './lark-bridge'
import { LarkCredentialStore, type LarkAppCredential } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'
import type { LarkInboundMessageEvent } from './lark-ws-events'
import { BOT_LARK_METHODS } from '../runtime/rpc/methods/bots-lark'
import type { RpcContext } from '../runtime/rpc/core'

const APP_ID = 'cli_a1b2c3d4e5f60001'
const APP_SECRET = 'sec_never_leak_9999'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

async function callMethod<T>(name: string, params: unknown, ctx: RpcContext): Promise<T> {
  const method = BOT_LARK_METHODS.find((m) => m.name === name)
  if (!method) {
    throw new Error(`Missing RPC method ${name}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dynamic RPC dispatch by name in unit test
  return (method.handler as (p: unknown, c: RpcContext) => Promise<T>)(params, ctx)
}

function makeBot(): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Bot record for RPC unit tests
  return {
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-scout',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsInput: true, done: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    larkApps: [],
    chatSessionId: null,
    createdAt: 1_700_000_000_000
  } as unknown as Bot
}

describe('Lark connection races', () => {
  let tmpDir: string
  let previousSecretStore: PropertyDescriptor | undefined
  let store: LarkCredentialStore
  let host: LarkHostService
  let bots: Bot[]
  let ctx: RpcContext

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-lark-races-'))
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (plaintext) => Buffer.from(plaintext, 'utf-8'),
      decryptString: (ciphertext) => ciphertext.toString('utf-8')
    })
    store = new LarkCredentialStore(join(tmpDir, 'lark-apps.enc'))
    bots = [makeBot()]
    host = new LarkHostService({
      userDataPath: tmpDir,
      credentialStore: store,
      stateStore: new LarkStateStore(join(tmpDir, 'lark-state.json')),
      getBots: () => bots,
      seam: () => null,
      host: () => ({}),
      connectRetryBaseMs: 25
    })
    vi.spyOn(host.wsManager, 'connectApp').mockResolvedValue(true)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext around the real host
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

  afterEach(() => {
    if (previousSecretStore) {
      Object.defineProperty(globalThis, SECRET_STORE_SLOT, previousSecretStore)
    } else {
      Reflect.deleteProperty(globalThis, SECRET_STORE_SLOT)
    }
    vi.restoreAllMocks()
    host.stop()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('keeps an owner who paired while the rotation probe ran', async () => {
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue(null)
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'not_requested',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    const first = await callMethod<{ ok: boolean; value?: { status: string } }>(
      'bots.lark.connectManual',
      {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: APP_SECRET,
        groupMode: 'mention_only'
      },
      ctx
    )
    expect(first.value?.status).toBe('pairing_needed')

    // The owner pairs while the rotation's probe is in flight.
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockImplementationOnce(async () => {
      await host.updateAppMetadata(APP_ID, { ownerOpenId: 'ou_owner_maya', ownerName: 'Maya Lin' })
      return {
        status: 'connected',
        groupMsgStatus: 'not_requested',
        botOpenId: 'ou_bot_scout',
        botName: 'Scout'
      }
    })
    const rotated = await callMethod<{ ok: boolean; value?: { status: string } }>(
      'bots.lark.connectManual',
      {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: 'sec_rotated',
        replaceAppId: APP_ID
      },
      ctx
    )

    expect(rotated.value?.status).toBe('connected')
    const saved = await store.getApp(APP_ID)
    expect(saved).toMatchObject({
      ownerOpenId: 'ou_owner_maya',
      ownerName: 'Maya Lin',
      appSecret: 'sec_rotated',
      groupMode: 'mention_only'
    })
  })

  it('does not write a stale checkApproval probe into a replacement installation', async () => {
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue(null)
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'not_requested',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await callMethod(
      'bots.lark.connectManual',
      {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: APP_SECRET,
        groupMode: 'mention_only'
      },
      ctx
    )
    expect((await store.getApp(APP_ID))?.groupMsgStatus).toBe('not_requested')

    const replacement: LarkAppCredential = {
      appId: APP_ID,
      appSecret: 'sec_group_read',
      region: 'feishu',
      botId: 'bot-scout',
      ownerOpenId: 'ou_owner_maya',
      groupMode: 'all_group_messages',
      groupMsgStatus: 'pending_admin',
      botOpenId: 'ou_bot_scout',
      updatedAt: '2026-12-14T10:00:00.000Z'
    }
    // A concurrent setup save replaces the record while the older probe is running.
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockImplementationOnce(async () => {
      await store.saveApp(replacement)
      return {
        status: 'connected',
        groupMsgStatus: 'not_requested',
        botOpenId: 'ou_bot_scout',
        botName: 'Scout'
      }
    })

    const res = await callMethod<{
      ok: boolean
      value?: { status: string; groupMsgStatus: string }
    }>('bots.lark.checkApproval', { appId: APP_ID }, ctx)

    // The stale probe answers for the app it read, so the replacement keeps its pending-approval state.
    expect(res.value).toEqual({ status: 'pending_admin', groupMsgStatus: 'pending_admin' })
    expect((await store.getApp(APP_ID))?.groupMsgStatus).toBe('pending_admin')
  })

  it('drops a message the identity recheck delayed past a replacement for another agent', async () => {
    const otherBot = { ...makeBot(), id: 'bot-writer', name: 'Writer' }
    bots = [makeBot(), otherBot]
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue(null)
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'not_requested',
      botName: 'Scout'
    })
    await callMethod(
      'bots.lark.connectManual',
      {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: APP_SECRET,
        groupMode: 'mention_only'
      },
      ctx
    )
    expect((await store.getApp(APP_ID))?.botOpenId).toBeUndefined()

    const replacement: LarkAppCredential = {
      appId: APP_ID,
      appSecret: 'sec_writer',
      region: 'feishu',
      botId: 'bot-writer',
      ownerOpenId: 'ou_owner_maya',
      groupMode: 'mention_only',
      groupMsgStatus: 'not_requested',
      updatedAt: '2026-12-14T10:00:00.000Z'
    }
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockImplementationOnce(async () => {
      await host.disconnectApp(APP_ID, { deleteCredentials: true })
      await host.connectApp(replacement)
      return { status: 'connected', groupMsgStatus: 'not_requested', botName: 'Scout' }
    })
    const dispatched = vi
      .spyOn(LarkBridge.prototype, 'dispatchInbound')
      .mockResolvedValue(undefined)
    type SocketHandlers = {
      handlers: { onMessage: (event: LarkInboundMessageEvent) => Promise<void> }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: frame dispatch has no public entry, and the shape above mirrors LarkWsManager's handler map.
    const socket = host.wsManager as unknown as SocketHandlers
    const handlers = socket.handlers

    await handlers.onMessage({
      appId: APP_ID,
      messageId: 'om_delayed',
      chatId: 'oc_dm_maya',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'hi' }),
      senderOpenId: 'ou_owner_maya',
      senderType: 'user',
      mentions: []
    })

    expect(dispatched).not.toHaveBeenCalled()
  })

  it('refuses to resurrect an app removed while the rotation probe ran', async () => {
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue({
      creatorId: 'ou_owner_maya'
    })
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'not_requested',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await callMethod(
      'bots.lark.connectManual',
      {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: APP_SECRET,
        groupMode: 'mention_only'
      },
      ctx
    )
    expect((await store.getApp(APP_ID))?.ownerOpenId).toBe('ou_owner_maya')
    const botAppsBefore = bots[0]?.larkApps
    const connectsBefore = vi.mocked(host.wsManager.connectApp).mock.calls.length

    // The owner removes the connector while the rotation probe is in flight.
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockImplementationOnce(async () => {
      await host.disconnectApp(APP_ID, { deleteCredentials: true })
      return {
        status: 'connected',
        groupMsgStatus: 'not_requested',
        botOpenId: 'ou_bot_scout',
        botName: 'Scout'
      }
    })
    const rotated = await callMethod(
      'bots.lark.connectManual',
      {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: 'sec_rotated',
        replaceAppId: APP_ID
      },
      ctx
    )

    expect(rotated).toEqual({ ok: false, error: 'app_not_found' })
    expect(await store.getApp(APP_ID)).toBeNull()
    expect(bots[0]?.larkApps).toEqual(botAppsBefore)
    expect(vi.mocked(host.wsManager.connectApp).mock.calls.length).toBe(connectsBefore)
  })

  it('refuses to overwrite an app another agent re-added while the rotation probe ran', async () => {
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue({
      creatorId: 'ou_owner_maya'
    })
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'not_requested',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await callMethod(
      'bots.lark.connectManual',
      {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: APP_SECRET,
        groupMode: 'mention_only'
      },
      ctx
    )
    const botAppsBefore = bots[0]?.larkApps
    const connectsBefore = vi.mocked(host.wsManager.connectApp).mock.calls.length
    const replacement: LarkAppCredential = {
      appId: APP_ID,
      appSecret: 'sec_writer',
      region: 'feishu',
      botId: 'bot-writer',
      ownerOpenId: 'ou_owner_writer',
      groupMode: 'mention_only',
      groupMsgStatus: 'not_requested',
      updatedAt: '2026-12-14T10:00:00.000Z'
    }

    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockImplementationOnce(async () => {
      await store.saveApp(replacement)
      return {
        status: 'connected',
        groupMsgStatus: 'not_requested',
        botOpenId: 'ou_bot_scout',
        botName: 'Scout'
      }
    })
    const rotated = await callMethod(
      'bots.lark.connectManual',
      {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: 'sec_rotated',
        replaceAppId: APP_ID
      },
      ctx
    )

    expect(rotated).toEqual({ ok: false, error: 'app_already_linked' })
    expect(await store.getApp(APP_ID)).toMatchObject({
      botId: 'bot-writer',
      appSecret: 'sec_writer',
      ownerOpenId: 'ou_owner_writer'
    })
    expect(bots[0]?.larkApps).toEqual(botAppsBefore)
    expect(vi.mocked(host.wsManager.connectApp).mock.calls.length).toBe(connectsBefore)
  })

  it('refuses to overwrite a reinstalled app for the same bot', async () => {
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue(null)
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'not_requested',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await callMethod(
      'bots.lark.connectManual',
      {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: APP_SECRET,
        groupMode: 'mention_only'
      },
      ctx
    )
    const original = await store.getApp(APP_ID)
    expect(original).not.toBeNull()

    // A recovery-style write saves the same App ID for the same bot with a new installation id.
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockImplementationOnce(async () => {
      await store.saveApp({
        appId: APP_ID,
        appSecret: 'sec_recovered',
        region: 'feishu',
        botId: 'bot-scout',
        ownerOpenId: 'ou_owner_recovered',
        groupMode: 'mention_only',
        groupMsgStatus: 'not_requested',
        updatedAt: '2026-12-14T10:00:00.000Z'
      })
      return {
        status: 'connected',
        groupMsgStatus: 'not_requested',
        botOpenId: 'ou_bot_scout',
        botName: 'Scout'
      }
    })
    const rotated = await callMethod(
      'bots.lark.connectManual',
      {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: 'sec_rotated',
        replaceAppId: APP_ID
      },
      ctx
    )

    expect(rotated).toEqual({ ok: false, error: 'app_already_linked' })
    const saved = await store.getApp(APP_ID)
    expect(saved).toMatchObject({
      appSecret: 'sec_recovered',
      ownerOpenId: 'ou_owner_recovered'
    })
    expect(saved?.installationId).not.toBe(original?.installationId)
  })

  it('keeps a pairing that completed while the creator lookup ran', async () => {
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue(null)
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'not_requested',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await callMethod(
      'bots.lark.connectManual',
      {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: APP_SECRET,
        groupMode: 'mention_only'
      },
      ctx
    )
    expect((await store.getApp(APP_ID))?.ownerOpenId).toBeUndefined()

    // Pairing lands inside the creator lookup; the creator id it returns must not roll it back.
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockImplementationOnce(async () => {
      await host.updateAppMetadata(APP_ID, {
        ownerOpenId: 'ou_owner_pairing',
        ownerName: 'Pairing Owner'
      })
      return { creatorId: 'ou_creator_app' }
    })
    const rotated = await callMethod<{ ok: boolean; value?: { status: string } }>(
      'bots.lark.connectManual',
      {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: 'sec_rotated',
        replaceAppId: APP_ID
      },
      ctx
    )

    expect(rotated.value?.status).toBe('connected')
    expect(await store.getApp(APP_ID)).toMatchObject({
      ownerOpenId: 'ou_owner_pairing',
      ownerName: 'Pairing Owner',
      appSecret: 'sec_rotated'
    })
  })

  it('keeps a pairing written just before the guarded save', async () => {
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue({
      creatorId: 'ou_creator_app'
    })
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'not_requested',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await callMethod(
      'bots.lark.connectManual',
      {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: APP_SECRET,
        groupMode: 'mention_only'
      },
      ctx
    )

    // Pairing completes after the creator lookup, while this save is waiting for the write lock.
    const guarded = store.saveAppGuarded.bind(store)
    vi.spyOn(store, 'saveAppGuarded').mockImplementationOnce(async (input, guard) => {
      await host.updateAppMetadata(APP_ID, {
        ownerOpenId: 'ou_owner_late',
        ownerName: 'Late Owner'
      })
      return guarded(input, guard)
    })
    const rotated = await callMethod(
      'bots.lark.connectManual',
      {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: 'sec_rotated',
        replaceAppId: APP_ID
      },
      ctx
    )

    expect(rotated).toMatchObject({ ok: true, value: { status: 'connected' } })
    expect(await store.getApp(APP_ID)).toMatchObject({
      ownerOpenId: 'ou_owner_late',
      ownerName: 'Late Owner'
    })
  })

  it('rotates the secret in place when nothing else touches the app', async () => {
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue({
      creatorId: 'ou_owner_maya'
    })
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'not_requested',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await callMethod(
      'bots.lark.connectManual',
      {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: APP_SECRET,
        groupMode: 'mention_only'
      },
      ctx
    )
    const connectsBefore = vi.mocked(host.wsManager.connectApp).mock.calls.length

    const rotated = await callMethod<{ ok: boolean; value?: { status: string } }>(
      'bots.lark.connectManual',
      {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: 'sec_rotated',
        replaceAppId: APP_ID
      },
      ctx
    )

    expect(rotated).toMatchObject({ ok: true, value: { status: 'connected' } })
    expect(await store.getApp(APP_ID)).toMatchObject({
      appSecret: 'sec_rotated',
      ownerOpenId: 'ou_owner_maya',
      groupMode: 'mention_only'
    })
    expect(vi.mocked(host.wsManager.connectApp).mock.calls.length).toBe(connectsBefore + 1)
    expect(bots[0]?.larkApps?.[0]).toMatchObject({ appId: APP_ID, ownerOpenId: 'ou_owner_maya' })
  })

  it('guarded save checks the expected record and merges inside the write lock', async () => {
    await store.saveApp({
      appId: APP_ID,
      appSecret: 'sec_1',
      region: 'feishu',
      botId: 'bot-scout',
      groupMode: 'mention_only',
      groupMsgStatus: 'not_requested',
      ownerOpenId: 'ou_owner_paired',
      ownerName: 'Paired Owner',
      updatedAt: '2026-12-14T10:00:00.000Z'
    })
    const base = {
      appId: APP_ID,
      appSecret: 'sec_2',
      region: 'feishu' as const,
      botId: 'bot-scout',
      groupMode: 'mention_only' as const,
      groupMsgStatus: 'not_requested' as const
    }

    // A missing record (removed meanwhile) is never created by a guarded update.
    expect(
      await store.saveAppGuarded({ ...base, appId: 'cli_missing' }, { expect: () => false })
    ).toBeNull()
    expect(await store.getApp('cli_missing')).toBeNull()

    // The merge sees the record under the lock, so a pairing wins over the caller's stale snapshot.
    const saved = await store.saveAppGuarded(base, {
      expect: (existing) => existing?.installationId !== undefined,
      merge: (existing) => ({ ...base, ownerOpenId: existing?.ownerOpenId })
    })
    expect(saved?.ownerOpenId).toBe('ou_owner_paired')
    expect(saved?.appSecret).toBe('sec_2')
  })
})
