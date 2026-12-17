// The review's P0/P1 through the real call chain: `bots.wecom.state` / `bots.wecom.connect` handlers
// over a real host, credential store and loopback WeCom stand-in — no card fixture and no fixed code.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type {
  ConnectorWeComResult,
  ConnectorWeComState
} from '../../../../shared/connector-bot-wecom-contract'
import { setSecretStore } from '../../../../shared/secure-storage/secret-store'
import type { RpcContext } from '../core'
import { changeConnection } from '../../../bots/bot-connector-mutations'
import { removeWeComCard } from '../../../wecom/wecom-catalog'
import { BOT_WECOM_METHODS } from './bots-wecom'
import { WeComCredentialStore } from '../../../wecom/wecom-credential-store'
import { WeComHostService } from '../../../wecom/wecom-host-service'
import {
  startFakeWeComServer,
  waitFor,
  type FakeWeComServer
} from '../../../wecom/__tests__/fake-wecom-server'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const BOT_ID = 'wecom-bot-0001'
const OWNER = 'zhangsan'

type StateResult = ConnectorWeComResult<ConnectorWeComState>

function fakeSecretStore(): void {
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (plaintext) => Buffer.from(`ENC:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext) => ciphertext.subarray(4).toString('utf-8')
  })
}

function botRecord(): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host and this RPC read only id, paused, members and wecomBots.
  return { id: 'bot-a', name: 'Scout', paused: false, members: [], wecomBots: [] } as unknown as Bot
}

function handlerOf<TResult>(name: string): (params: unknown, ctx: RpcContext) => Promise<TResult> {
  const method = BOT_WECOM_METHODS.find((entry) => entry.name === name)
  if (!method) {
    throw new Error(`missing ${name}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each test passes exactly its method's params and asserts its own result.
  return method.handler as unknown as (params: unknown, ctx: RpcContext) => Promise<TResult>
}

describe('bots.wecom RPC over the real host', () => {
  const servers: FakeWeComServer[] = []
  const services: WeComHostService[] = []
  const dirs: string[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    fakeSecretStore()
  })

  afterEach(async () => {
    for (const service of services.splice(0)) {
      service.stop()
    }
    for (const server of servers.splice(0)) {
      await server.close()
    }
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function setup(
    beforeUpdate?: () => Promise<void>,
    reconcileBinding?: (entry: { wecomBotId: string }) => Promise<void>
  ) {
    const server = await startFakeWeComServer()
    servers.push(server)
    const dir = mkdtempSync(join(tmpdir(), 'wecom-rpc-'))
    dirs.push(dir)
    const bots: Bot[] = [botRecord()]
    const credentialStore = new WeComCredentialStore(join(dir, 'wecom', 'bots.enc'))
    const service = new WeComHostService({
      userDataPath: dir,
      reconcileBinding,
      removeBinding: (botId, id) => removeWeComCard(ctx.runtime, botId, id),
      getBots: () => bots,
      isEnabled: () => true,
      credentialStore,
      wsUrl: server.url,
      reconnectBaseMs: 5
    })
    services.push(service)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only bots and the WeCom host.
    const ctx = {
      runtime: {
        bots: {
          list: () => bots,
          update: async (id: string, edit: (bot: Bot) => Partial<Bot>) => {
            await beforeUpdate?.()
            const index = bots.findIndex((bot) => bot.id === id)
            bots[index] = { ...bots[index]!, ...edit(bots[index]!) }
            return bots[index]!
          }
        },
        wecomHost: service,
        wecomHostLifecycle: null
      }
    } as unknown as RpcContext
    return { server, ctx, bots, credentialStore, service }
  }

  it('removes the unfinished first card on restart and allows a fresh connection', async () => {
    const { ctx, bots, credentialStore, service } = await setup()
    await credentialStore.stageSetup('bot-a', BOT_ID)
    bots[0]!.wecomBots = [{ wecomBotId: BOT_ID }]
    await service.start()
    expect(bots[0]!.wecomBots).toEqual([])
    const connect = handlerOf<ConnectorWeComResult<unknown>>('bots.wecom.connect')
    expect(
      (await connect({ botId: 'bot-a', wecomBotId: BOT_ID, secret: 'test-only' }, ctx)).ok
    ).toBe(true)
    expect(await credentialStore.pendingUnlinks()).toEqual({})
  })

  it('reports a saved but inactive registration when the host stops during setup', async () => {
    const { ctx, credentialStore, service } = await setup(async () => {
      service.stop()
    })
    const connect = handlerOf<ConnectorWeComResult<unknown>>('bots.wecom.connect')
    expect(
      await connect({ botId: 'bot-a', wecomBotId: BOT_ID, secret: 'test-only' }, ctx)
    ).toMatchObject({ ok: false, error: 'wecom_saved_not_started' })
    expect((await credentialStore.getBot(BOT_ID))?.botId).toBe('bot-a')
    expect(service.getClient(BOT_ID)).toBeNull()
  })

  it('releases the socket despite unrelated deletion and repairs an interrupted disconnect on restart', async () => {
    let writable = false
    const { ctx, bots, credentialStore, service } = await setup(async () => {
      if (!writable) {
        throw new Error('disk busy')
      }
    })
    bots[0]!.wecomBots = [{ wecomBotId: BOT_ID }]
    const saved = await credentialStore.saveBot({
      botId: 'bot-a',
      wecomBotId: BOT_ID,
      secret: 'test-only'
    })
    service.connectBot(saved)
    const gate = Promise.withResolvers<void>()
    const deleting = changeConnection('other', null, () => gate.promise)
    try {
      const unlink = handlerOf<ConnectorWeComResult<unknown>>('bots.wecom.disconnect')
      const result = await unlink({ botId: 'bot-a', wecomBotId: BOT_ID }, ctx)
      expect(result.ok).toBe(false)
      expect(service.getClient(BOT_ID)).toBeNull()
      expect(await credentialStore.getBot(BOT_ID)).toBeNull()
      expect(bots[0]!.wecomBots).toHaveLength(1)
    } finally {
      gate.resolve()
      await deleting
    }
    writable = true
    await service.start()
    expect(bots[0]!.wecomBots).toEqual([])
    expect(await credentialStore.pendingUnlinks()).toEqual({})
    await credentialStore.saveBot({ botId: 'bot-b', wecomBotId: BOT_ID, secret: 'test-other' })
    expect((await credentialStore.getBot(BOT_ID))?.botId).toBe('bot-b')
  })

  it('unlinks both an open socket and a queued repair during unpublished startup', async () => {
    const unlink = handlerOf<ConnectorWeComResult<unknown>>('bots.wecom.disconnect')
    const pending: Promise<ConnectorWeComResult<unknown>>[] = []
    const { ctx, bots, service, credentialStore } = await setup(
      undefined,
      async ({ wecomBotId }) => {
        bots[0]!.wecomBots = [...(bots[0]!.wecomBots ?? []), { wecomBotId }]
        if (wecomBotId === 'middle') {
          for (const id of ['first', 'last']) {
            pending.push(unlink({ botId: 'bot-a', wecomBotId: id }, ctx))
          }
        }
      }
    )
    Object.assign(ctx.runtime, {
      wecomHost: null,
      wecomHostLifecycle: {
        credentialFilePath: () => credentialStore.path,
        currentService: () => service
      }
    })
    for (const id of ['first', 'middle', 'last']) {
      await credentialStore.saveBot({ botId: 'bot-a', wecomBotId: id, secret: 'test-only' })
    }
    await service.start()
    expect((await Promise.all(pending)).map((result) => result.ok)).toEqual([true, true])
    expect(service.getClient('first')).toBeNull()
    expect(service.getClient('middle')).not.toBeNull()
    expect(service.getClient('last')).toBeNull()
    expect(bots[0]!.wecomBots).toEqual([{ wecomBotId: 'middle' }])
  })

  it('allows offline unlink only for the bot that owns the credential', async () => {
    const { ctx, credentialStore, bots, server } = await setup()
    Object.assign(ctx.runtime, {
      wecomHost: null,
      wecomHostLifecycle: { credentialFilePath: () => credentialStore.path }
    })
    bots[0]!.wecomBots = [{ wecomBotId: BOT_ID }]
    await credentialStore.saveBot({ botId: 'bot-a', wecomBotId: BOT_ID, secret: 'test-only' })
    await credentialStore.saveBot({ botId: 'bot-b', wecomBotId: 'other', secret: 'test-other' })
    const unlink = handlerOf<ConnectorWeComResult<unknown>>('bots.wecom.disconnect')
    expect((await unlink({ botId: 'bot-a', wecomBotId: 'other' }, ctx)).ok).toBe(false)
    expect((await unlink({ botId: 'bot-a', wecomBotId: BOT_ID }, ctx)).ok).toBe(true)
    expect(bots[0]!.wecomBots).toEqual([])
    expect((await credentialStore.listBots()).map((entry) => entry.wecomBotId)).toEqual(['other'])
    expect(server.connections).toHaveLength(0)
  })

  it('does not publish credentials for a failed catalog update or rotate the previous secret', async () => {
    const { ctx, credentialStore, service } = await setup(async () => {
      throw new Error('read-only')
    })
    const connect = handlerOf<ConnectorWeComResult<unknown>>('bots.wecom.connect')
    const params = { botId: 'bot-a', wecomBotId: BOT_ID, secret: 'test-rotation' }
    expect((await connect(params, ctx)).ok).toBe(false)
    expect(await credentialStore.getBot(BOT_ID)).toBeNull()
    await credentialStore.saveBot({ ...params, secret: 'test-original' })
    expect((await connect(params, ctx)).ok).toBe(false)
    expect((await credentialStore.getBot(BOT_ID))?.secret).toBe('test-original')
    expect(service.getClient(BOT_ID)).toBeNull()
  })

  it('keeps an owner pairing received during a secret rotation on the same installation', async () => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let pause = false
    const { ctx, service, server, credentialStore } = await setup(async () => {
      if (pause) {
        entered.resolve()
        await release.promise
      }
    })
    await service.start()
    const connect =
      handlerOf<ConnectorWeComResult<{ bot: { pairingCode?: string } }>>('bots.wecom.connect')
    const params = { botId: 'bot-a', wecomBotId: BOT_ID, secret: 'test-original' }
    const first = await connect(params, ctx)
    const code = first.ok && first.value.bot.pairingCode
    await waitFor(() => service.connectedBotIds().includes(BOT_ID))
    pause = true
    const rotating = connect({ ...params, secret: 'test-rotated' }, ctx)
    await entered.promise
    const received = Promise.withResolvers<void>()
    service.onInbound = () => received.resolve()
    server.pushMessage(server.connections[0]!, {
      msgid: 'pair-during-save',
      aibotid: BOT_ID,
      chattype: 'single',
      from: { userid: OWNER },
      msgtype: 'text',
      text: { content: `pair ${code}` }
    })
    await received.promise
    release.resolve()
    expect((await rotating).ok).toBe(true)
    await waitFor(async () => (await credentialStore.getBot(BOT_ID))?.ownerWecomUserId === OWNER)
    expect(await credentialStore.getBot(BOT_ID)).toMatchObject({
      secret: 'test-rotated',
      ownerWecomUserId: OWNER
    })
  })

  it('returns a pairing code from bots.wecom.state for a saved bot with no owner', async () => {
    const { ctx, credentialStore, service } = await setup()
    await credentialStore.saveBot({
      wecomBotId: BOT_ID,
      secret: 'secret-0001-aaaa',
      botId: 'bot-a'
    })
    await service.start()

    const result = await handlerOf<StateResult>('bots.wecom.state')(null, ctx)

    expect(result.ok && result.value.bots[0]?.pairingCode).toMatch(/^\d{6}$/)
  })

  it('answers bots.wecom.connect with the pairing code the card then shows', async () => {
    const { ctx, service, server } = await setup()
    await service.start()

    const result = await handlerOf<ConnectorWeComResult<{ bot: { pairingCode?: string } }>>(
      'bots.wecom.connect'
    )({ botId: 'bot-a', wecomBotId: BOT_ID, secret: 'secret-0001-aaaa' }, ctx)

    expect(result.ok).toBe(true)
    expect(result.ok && result.value.bot.pairingCode).toMatch(/^\d{6}$/)
    await waitFor(() => server.connections.length === 1)
  })

  it('keeps the paired owner when the same binding is connected again with a new Secret', async () => {
    const { ctx, bots, credentialStore, server } = await setup()
    const first = await handlerOf<ConnectorWeComResult<{ bot: { pairingCode?: string } }>>(
      'bots.wecom.connect'
    )({ botId: 'bot-a', wecomBotId: BOT_ID, secret: 'secret-0001-aaaa' }, ctx)
    await waitFor(() => server.connections.length === 1)
    const code = first.ok ? first.value.bot.pairingCode : undefined
    expect(code).toMatch(/^\d{6}$/)

    server.pushMessage(server.connections[0]!, {
      msgid: 'msg-pair',
      aibotid: BOT_ID,
      chattype: 'single',
      from: { userid: OWNER },
      msgtype: 'text',
      text: { content: `pair ${code}` }
    })
    await waitFor(async () => (await credentialStore.getBot(BOT_ID))?.ownerWecomUserId === OWNER)

    const second = await handlerOf<
      ConnectorWeComResult<{ bot: { ownerWecomUserId?: string; pairingCode?: string } }>
    >('bots.wecom.connect')(
      {
        botId: 'bot-a',
        wecomBotId: BOT_ID,
        secret: 'secret-0002-bbbb',
        replaceWecomBotId: BOT_ID
      },
      ctx
    )

    expect(second.ok).toBe(true)
    expect(second.ok && second.value.bot.ownerWecomUserId).toBe(OWNER)
    expect(second.ok && second.value.bot.pairingCode).toBeUndefined()
    expect(bots[0]!.wecomBots?.[0]).toMatchObject({
      wecomBotId: BOT_ID,
      ownerWecomUserId: OWNER
    })
    const stored = await credentialStore.getBot(BOT_ID)
    expect(stored?.ownerWecomUserId).toBe(OWNER)
    expect(stored?.secret).toBe('secret-0002-bbbb')
    await waitFor(
      () => server.connections.at(-1)!.subscribeBody.at(-1)?.secret === 'secret-0002-bbbb',
      3_000
    )
  })
})
