import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { BOT_LARK_OFF } from '../../../../shared/connector-bot-lark-contract'
import { setSecretStore } from '../../../../shared/secure-storage/secret-store'
import { LarkCredentialStore } from '../../../lark/lark-credential-store'
import { LarkHostService } from '../../../lark/lark-host-service'
import { LarkRestClient } from '../../../lark/lark-rest-client'
import { LarkStateStore } from '../../../lark/lark-state-store'
import type { RpcContext } from '../core'
import { BOT_LARK_METHODS } from './bots-lark'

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

function makeBot(larkApps: Bot['larkApps'] = []): Bot {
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
    larkApps,
    chatSessionId: null,
    createdAt: 1_700_000_000_000
  } as unknown as Bot
}

describe('BOT_LARK_METHODS', () => {
  let tmpDir: string
  let previousSecretStore: PropertyDescriptor | undefined
  let store: LarkCredentialStore
  let stateStore: LarkStateStore
  let host: LarkHostService
  let bots: Bot[]
  let ctx: RpcContext

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-lark-rpc-'))
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (plaintext) => Buffer.from(plaintext, 'utf-8'),
      decryptString: (ciphertext) => ciphertext.toString('utf-8')
    })
    store = new LarkCredentialStore(join(tmpDir, 'lark-apps.enc'))
    stateStore = new LarkStateStore(join(tmpDir, 'lark-state.sqlite'))
    bots = [makeBot()]
    host = new LarkHostService({
      userDataPath: tmpDir,
      credentialStore: store,
      stateStore,
      getBots: () => bots,
      seam: () => null,
      host: () => ({})
    })
    vi.spyOn(host.wsManager, 'connectApp').mockResolvedValue(true)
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
    await host.stop()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns BOT_LARK_OFF for every method when the switch is off', async () => {
    const res = await callMethod('bots.lark.state', null, ctx)
    expect(res).toEqual({ ok: false, error: BOT_LARK_OFF })
  })

  it('connects manually, supports approval check, people lookup, redacted diagnostics, and disconnect', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'

    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'pending_admin',
      groupMsgStatus: 'pending_admin',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue({
      creatorId: 'ou_owner_maya'
    })

    const connectRes = await callMethod(
      'bots.lark.connectManual',
      { botId: 'bot-scout', region: 'feishu', appId: APP_ID, appSecret: APP_SECRET },
      ctx
    )
    expect(connectRes).toMatchObject({
      ok: true,
      value: {
        status: 'pending_admin',
        app: { appId: APP_ID, region: 'feishu', ownerOpenId: 'ou_owner_maya' }
      }
    })
    expect(bots[0]?.larkApps).toHaveLength(1)

    stateStore.recordSeenPerson(APP_ID, 'ou_daniel', 'Daniel Cho', 1_700_000_000_000)
    vi.spyOn(LarkRestClient.prototype, 'listChats').mockResolvedValue({ items: [], hasMore: false })
    const peopleRes = await callMethod('bots.lark.people', { appId: APP_ID, query: 'dan' }, ctx)
    expect(peopleRes).toEqual({
      ok: true,
      value: { people: [{ openId: 'ou_daniel', name: 'Daniel Cho' }] }
    })

    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'active',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    const approvalRes = await callMethod('bots.lark.checkApproval', { appId: APP_ID }, ctx)
    expect(approvalRes).toEqual({
      ok: true,
      value: { status: 'connected', groupMsgStatus: 'active' }
    })

    const diagRes = await callMethod<{ ok: boolean; value?: { json: string } }>(
      'bots.lark.exportDiagnostics',
      { appId: APP_ID },
      ctx
    )
    expect(diagRes.ok).toBe(true)
    const json = diagRes.value?.json ?? ''
    expect(json).toContain('cli_****0001')
    expect(json).not.toContain(APP_SECRET)
    expect(json).not.toContain(APP_ID)

    const disconnectRes = await callMethod(
      'bots.lark.disconnect',
      { botId: 'bot-scout', appId: APP_ID },
      ctx
    )
    expect(disconnectRes).toEqual({ ok: true, value: undefined })
    expect(await store.getApp(APP_ID)).toBeNull()
    expect(bots[0]?.larkApps).toEqual([])
  })
})
