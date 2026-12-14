// Regressions from the independent review of 84d1034b: pairing must happen in production, a new
// Secret must reach the wire, and a paired bot must keep its identity when the binding is re-saved.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { WeComCredentialStore } from './wecom-credential-store'
import { WeComHostService } from './wecom-host-service'
import { WeComStateStore } from './wecom-state-store'
import { startFakeWeComServer, waitFor, type FakeWeComServer } from './__tests__/fake-wecom-server'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const BOT_ID = 'wecom-bot-0001'
const OWNER = 'zhangsan'
const STRANGER = 'lisi'
const GROUP = 'wr_group_0001'

function fakeSecretStore(): void {
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (plaintext) => Buffer.from(`ENC:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext) => ciphertext.subarray(4).toString('utf-8')
  })
}

function botRecord(overrides: Record<string, unknown> = {}): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host reads only id, paused, members and wecomBots.
  return {
    id: 'bot-a',
    name: 'Scout',
    paused: false,
    members: [],
    wecomBots: [],
    ...overrides
  } as unknown as Bot
}

describe('WeCom review regressions', () => {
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

  async function setup(options: { bots?: Bot[] } = {}) {
    const server = await startFakeWeComServer()
    servers.push(server)
    const dir = mkdtempSync(join(tmpdir(), 'wecom-review-'))
    dirs.push(dir)
    const credentialStore = new WeComCredentialStore(join(dir, 'wecom', 'bots.enc'))
    const stateStore = new WeComStateStore(join(dir, 'wecom', 'state.json'))
    const paired: { wecomBotId: string; botId: string; ownerWecomUserId: string }[] = []
    const service = new WeComHostService({
      userDataPath: dir,
      getBots: () => options.bots ?? [botRecord()],
      isEnabled: () => true,
      credentialStore,
      stateStore,
      wsUrl: server.url,
      reconnectBaseMs: 5,
      onOwnerPaired: async (owner) => {
        paired.push(owner)
      }
    })
    services.push(service)
    return { server, service, credentialStore, stateStore, dir, paired }
  }

  async function connect(options: { bots?: Bot[] } = {}) {
    const context = await setup(options)
    const credential = await context.credentialStore.saveBot({
      wecomBotId: BOT_ID,
      secret: 'old-secret-aaaaaaaa',
      botId: 'bot-a'
    })
    context.service.connectBot(credential)
    await waitFor(() => context.service.connectedBotIds().includes(BOT_ID))
    return { ...context, credential }
  }

  function statusOf(states: Awaited<ReturnType<WeComHostService['listBotStates']>>) {
    return states.find((entry) => entry.wecomBotId === BOT_ID)
  }

  it('shows the pairing code of a saved bot that has no owner, so an owner can be made', async () => {
    const { service, credentialStore } = await setup()
    await credentialStore.saveBot({
      wecomBotId: BOT_ID,
      secret: 'old-secret-aaaaaaaa',
      botId: 'bot-a'
    })

    const status = statusOf(await service.listBotStates())

    expect(status?.pairingCode).toMatch(/^\d{6}$/)
  })

  it('pairs the sender of the shown code in a direct message, then stops showing it', async () => {
    const { service, server, credentialStore, paired } = await connect()
    const code = statusOf(await service.listBotStates())?.pairingCode
    expect(code).toMatch(/^\d{6}$/)

    server.pushMessage(server.connections[0]!, {
      msgid: 'msg-pair',
      aibotid: BOT_ID,
      chattype: 'single',
      from: { userid: OWNER },
      msgtype: 'text',
      text: { content: `pair ${code}` }
    })
    await waitFor(async () => paired.length === 1)

    expect(paired[0]).toMatchObject({ wecomBotId: BOT_ID, ownerWecomUserId: OWNER })
    expect((await credentialStore.getBot(BOT_ID))?.ownerWecomUserId).toBe(OWNER)
    expect(statusOf(await service.listBotStates())?.pairingCode).toBeUndefined()
  })

  it('keeps the paired owner across a restart', async () => {
    const { service, server, credentialStore, stateStore, dir, paired } = await connect()
    const code = statusOf(await service.listBotStates())?.pairingCode
    server.pushMessage(server.connections[0]!, {
      msgid: 'msg-pair',
      aibotid: BOT_ID,
      chattype: 'single',
      from: { userid: OWNER },
      msgtype: 'text',
      text: { content: `pair ${code}` }
    })
    await waitFor(async () => paired.length === 1)
    service.stop()

    const restarted = new WeComHostService({
      userDataPath: dir,
      getBots: () => [botRecord()],
      isEnabled: () => true,
      credentialStore,
      stateStore,
      wsUrl: server.url,
      reconnectBaseMs: 5
    })
    services.push(restarted)
    await restarted.start()

    const status = statusOf(await restarted.listBotStates())
    expect(status?.ownerWecomUserId).toBe(OWNER)
    expect(status?.pairingCode).toBeUndefined()
    // A stopped lifecycle must not leave the next one disconnected.
    await waitFor(() => restarted.connectedBotIds().includes(BOT_ID))
  })

  it('never pairs from a group message, even with the right code', async () => {
    const { service, server, credentialStore, paired, stateStore } = await connect()
    const code = statusOf(await service.listBotStates())?.pairingCode

    server.pushMessage(server.connections[0]!, {
      msgid: 'msg-group-pair',
      aibotid: BOT_ID,
      chattype: 'group',
      chatid: GROUP,
      from: { userid: OWNER },
      msgtype: 'text',
      text: { content: `pair ${code}` }
    })
    // Answered (a notice), so the refusal to pair is what the assertion sees, not a slow tick.
    await waitFor(() => stateStore.hasSeenMessage(BOT_ID, 'msg-group-pair'))

    expect(paired).toEqual([])
    expect((await credentialStore.getBot(BOT_ID))?.ownerWecomUserId).toBeUndefined()
  })

  it('pairs whoever sends the code, because the code itself is the credential', async () => {
    const { service, server, credentialStore, paired } = await connect()
    const code = statusOf(await service.listBotStates())?.pairingCode

    server.pushMessage(server.connections[0]!, {
      msgid: 'msg-stranger-pair',
      aibotid: BOT_ID,
      chattype: 'single',
      from: { userid: STRANGER },
      msgtype: 'text',
      text: { content: `pair ${code}` }
    })
    await waitFor(async () => paired.length === 1)

    // The code is the credential: whoever sends it becomes the owner, and nobody else does.
    expect(paired[0]?.ownerWecomUserId).toBe(STRANGER)
    expect((await credentialStore.getBot(BOT_ID))?.ownerWecomUserId).toBe(STRANGER)
  })

  it('reaches the wire with a new Secret for the same BotID, on one connection only', async () => {
    const { service, server, credentialStore } = await connect()
    const opened = server.connections.length
    const rotated = await credentialStore.saveBot({
      wecomBotId: BOT_ID,
      secret: 'new-secret-bbbbbbbb',
      botId: 'bot-a'
    })

    service.connectBot(rotated)
    await waitFor(
      () => server.connections.at(-1)!.subscribeBody.at(-1)?.secret === 'new-secret-bbbbbbbb'
    )

    expect(server.connections.length).toBe(opened + 1)
    expect(server.connections.at(-1)!.subscribeBody.at(-1)?.secret).toBe('new-secret-bbbbbbbb')
    expect(service.connectedBotIds()).toEqual([BOT_ID])
  })

  it('does not reconnect when the same configuration is saved again', async () => {
    const { service, server, credentialStore } = await connect()
    const opened = server.connections.length
    const live = service.getClient(BOT_ID)

    service.connectBot((await credentialStore.getBot(BOT_ID))!)

    // The same binding keeps the very socket it had, so nothing new can open.
    expect(service.getClient(BOT_ID)).toBe(live)
    expect(server.connections.length).toBe(opened)
  })

  it('drops the replies it still owed once another host takes the connection', async () => {
    const { service, server, stateStore } = await connect()
    stateStore.rememberReplyBinding({
      wecomBotId: BOT_ID,
      externalId: `${BOT_ID}:single:${OWNER}`,
      deliveryId: 'msg-owed',
      reqId: 'callback_msg-owed',
      createdAt: 1_000
    })

    server.pushEvent(server.connections[0]!, 'disconnected_event')
    await waitFor(async () => (await service.listBotStates())[0]?.failureReason === 'takeover')

    expect(stateStore.getReplyBinding(`${BOT_ID}:single:${OWNER}`, 'msg-owed')).toBeNull()
  })

  it('answers a platform re-push of the same callback once', async () => {
    const { service, server, stateStore, paired } = await connect()
    const code = statusOf(await service.listBotStates())?.pairingCode
    // A re-push of the same callback, twice: a paired-owner message wakes one turn, not two.
    server.pushMessage(server.connections[0]!, {
      msgid: 'msg-pair',
      aibotid: BOT_ID,
      chattype: 'single',
      from: { userid: OWNER },
      msgtype: 'text',
      text: { content: `pair ${code}` }
    })
    server.pushMessage(server.connections[0]!, {
      msgid: 'msg-pair',
      aibotid: BOT_ID,
      chattype: 'single',
      from: { userid: OWNER },
      msgtype: 'text',
      text: { content: `pair ${code}` }
    })
    await waitFor(() => stateStore.hasSeenMessage(BOT_ID, 'msg-pair'))

    expect(paired).toHaveLength(1)
  })

  it('keeps the owner when the same binding is saved again through the connect path', async () => {
    const { service, server, credentialStore, paired } = await connect()
    const code = statusOf(await service.listBotStates())?.pairingCode
    server.pushMessage(server.connections[0]!, {
      msgid: 'msg-pair',
      aibotid: BOT_ID,
      chattype: 'single',
      from: { userid: OWNER },
      msgtype: 'text',
      text: { content: `pair ${code}` }
    })
    await waitFor(async () => paired.length === 1)

    // Saving the same BotID with a fresh Secret is a credential rotation, not a new binding.
    const saved = await credentialStore.saveBot({
      wecomBotId: BOT_ID,
      secret: 'rotated-secret-cccccccc',
      botId: 'bot-a',
      ownerWecomUserId: (await credentialStore.getBot(BOT_ID))?.ownerWecomUserId
    })
    service.connectBot(saved)

    expect((await credentialStore.getBot(BOT_ID))?.ownerWecomUserId).toBe(OWNER)
    expect(statusOf(await service.listBotStates())?.ownerWecomUserId).toBe(OWNER)
  })
})
