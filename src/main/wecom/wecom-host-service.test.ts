import { prepareWeComRemoval } from '../connector-cloud/local-connector-bot-forget'
import { removalStaged, stageWeComRemoval } from './wecom-deletion-marker'
import { readFile, writeFile } from 'node:fs/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { WeComCredentialStore } from './wecom-credential-store'
import { WeComHostService } from './wecom-host-service'
import { startFakeWeComServer, waitFor, type FakeWeComServer } from './__tests__/fake-wecom-server'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const FIXED_AT = '2026-01-05T09:30:00.000Z'

function fakeSecretStore(): void {
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (plaintext) => Buffer.from(`ENC:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext) => ciphertext.subarray(4).toString('utf-8')
  })
}

function botRecord(id: string): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host reads only id, paused and wecomBots.
  return {
    id,
    name: id,
    wecomBots: []
  } as unknown as Bot
}

describe('WeComHostService', () => {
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
    bots: Bot[] = [botRecord('bot-a')],
    reconcileBinding?: (binding: { botId: string }) => Promise<void>
  ) {
    const server = await startFakeWeComServer()
    servers.push(server)
    const dir = mkdtempSync(join(tmpdir(), 'wecom-host-'))
    dirs.push(dir)
    const credentialStore = new WeComCredentialStore(join(dir, 'wecom', 'bots.enc'))
    const service = new WeComHostService({
      userDataPath: dir,
      getBots: () => bots,
      reconcileBinding,
      isEnabled: () => true,
      credentialStore,
      now: () => Date.parse(FIXED_AT),
      wsUrl: server.url,
      reconnectBaseMs: 5
    })
    services.push(service)
    return { server, credentialStore, service }
  }

  it('does not report a reconnect when reconciliation stopped the host', async () => {
    const { service, credentialStore } = await setup([botRecord('bot-a')], async () => {
      service.stop()
    })
    await credentialStore.saveBot({ botId: 'bot-a', wecomBotId: 'demo', secret: 'test-only' })
    expect(await service.reconnectBot('demo')).toBe(false)
    expect(service.getClient('demo')).toBeNull()
  })

  it('isolates a failed catalog repair and retries only the skipped binding', async () => {
    let blocked = true
    const { service, credentialStore } = await setup(
      [botRecord('bot-a'), botRecord('bot-b')],
      async ({ botId }) => {
        if (blocked && botId === 'bot-a') {
          throw new Error('read-only')
        }
      }
    )
    for (const botId of ['bot-a', 'bot-b']) {
      await credentialStore.saveBot({ botId, wecomBotId: botId, secret: 'test-only' })
    }
    await service.start()
    await waitFor(() => service.connectedBotIds().includes('bot-b'))
    expect(service.getClient('bot-a')).toBeNull()
    expect(await service.reconnectBot('bot-a')).toBe(false)
    blocked = false
    expect(await service.reconnectBot('bot-a')).toBe(true)
    await waitFor(() => service.connectedBotIds().length === 2)
  })

  it('delivers a second chat while the first destination is refusing posts', async () => {
    const { server, service, credentialStore } = await setup()
    server.setReplyPolicy((frame) => (frame.body?.chatid === 'blocked' ? 'refuse' : 'ack'))
    await credentialStore.saveBot({
      botId: 'bot-a',
      wecomBotId: 'demo',
      secret: 'example',
      ownerWecomUserId: 'owner',
      jobs: ['blocked', 'available'].map((id, i) => ({
        id,
        externalId: `demo:group:${id}`,
        sender: 'owner',
        text: 'reminder',
        due: Date.parse(FIXED_AT) - 1000 + i,
        acknowledged: 0
      }))
    })
    await service.start()
    await waitFor(() => server.replies.some((frame) => frame.body?.chatid === 'available'))
    const blocked = (await credentialStore.getBot('demo'))?.jobs?.find(
      (job) => job.id === 'blocked'
    )
    expect(blocked?.retryAfter).toBe(Date.parse(FIXED_AT) + 30000)
  })

  it('resumes a due reminder only in its original chat and keeps its text out of status', async () => {
    const { server, service, credentialStore } = await setup()
    const saved = await credentialStore.saveBot({
      botId: 'bot-a',
      wecomBotId: 'wecom-demo',
      secret: 'test-only-value',
      ownerWecomUserId: 'owner'
    })
    await credentialStore.changeJobs(saved, (jobs) =>
      jobs.push({
        id: 'sample',
        externalId: 'wecom-demo:group:group-one',
        sender: 'owner',
        text: 'demo reminder',
        due: Date.parse(FIXED_AT) - 1000,
        acknowledged: 0
      })
    )
    await service.start()
    await waitFor(() => server.replies.length > 0)
    expect(server.replies[0]?.body).toMatchObject({
      chatid: 'group-one',
      markdown: { content: 'demo reminder' }
    })
    expect(JSON.stringify(await service.listBotStates())).not.toContain('demo reminder')
    await credentialStore.deleteBot(saved.wecomBotId)
    await credentialStore.saveBot({
      wecomBotId: 'wecom-demo',
      botId: 'bot-a',
      secret: 'another-test-value',
      ownerWecomUserId: 'owner'
    })
    await expect(credentialStore.changeJobs(saved, (jobs) => jobs.length)).rejects.toThrow(
      'wecom_binding_changed'
    )
  })

  it('opens one connection per BotID even when the same bot is connected twice', async () => {
    const { server, service, credentialStore } = await setup()
    const credential = await credentialStore.saveBot({
      wecomBotId: 'wecom-bot-0001',
      secret: 'secret-0001-aaaaaaaa',
      botId: 'bot-a'
    })

    service.connectBot(credential)
    service.connectBot(credential)

    await waitFor(() => server.connections.length === 1)
    await waitFor(() => service.connectedBotIds().includes('wecom-bot-0001'))
    expect(server.connections).toHaveLength(1)
  })

  it('keeps two different BotIDs on their own connections', async () => {
    const { server, service, credentialStore } = await setup([
      botRecord('bot-a'),
      botRecord('bot-b')
    ])

    service.connectBot(
      await credentialStore.saveBot({
        wecomBotId: 'wecom-bot-0001',
        secret: 'secret-0001-aaaaaaaa',
        botId: 'bot-a'
      })
    )
    service.connectBot(
      await credentialStore.saveBot({
        wecomBotId: 'wecom-bot-0002',
        secret: 'secret-0002-bbbbbbbb',
        botId: 'bot-b'
      })
    )

    await waitFor(() => service.connectedBotIds().length === 2)
    expect(server.connections).toHaveLength(2)
    const statuses = await service.listBotStates()
    expect(statuses.map((status) => [status.wecomBotId, status.connectionState])).toEqual([
      ['wecom-bot-0001', 'connected'],
      ['wecom-bot-0002', 'connected']
    ])
  })

  it('shows taken_over and stops competing once another host subscribes', async () => {
    const { server, service, credentialStore } = await setup()
    const saved = await credentialStore.saveBot({
      wecomBotId: 'wecom-bot-0001',
      secret: 'secret-0001-aaaaaaaa',
      botId: 'bot-a'
    })
    service.connectBot(saved)
    await waitFor(() => service.connectedBotIds().length === 1)

    server.pushEvent(server.connections[0]!, 'disconnected_event')
    await waitFor(async () => (await service.listBotStates())[0]?.failureReason === 'takeover')

    expect(await service.listBotStates()).toMatchObject([
      { wecomBotId: 'wecom-bot-0001', connectionState: 'taken_over', failureReason: 'takeover' }
    ])
    // Reconnecting by hand after a takeover is the owner's call; nothing here fights for it.
    service.connectBot({
      wecomBotId: 'wecom-bot-0001',
      secret: 'secret-0001-aaaaaaaa',
      botId: 'bot-a',
      updatedAt: FIXED_AT
    })
    expect(server.connections).toHaveLength(1)
  })

  it('reconnects a bot whose Secret was refused once the owner replaces it', async () => {
    const { server, service, credentialStore } = await setup()
    server.refuseSubscribeWith(4010)
    const saved = await credentialStore.saveBot({
      wecomBotId: 'wecom-bot-0001',
      secret: 'wrong-secret-aaaaaa',
      botId: 'bot-a'
    })
    service.connectBot(saved)
    await waitFor(
      async () => (await service.listBotStates())[0]?.failureReason === 'auth_error',
      3_000
    )

    server.refuseSubscribeWith(null)
    await credentialStore.saveBot({
      wecomBotId: 'wecom-bot-0001',
      secret: 'right-secret-aaaaaa',
      botId: 'bot-a'
    })
    expect(await service.reconnectBot('wecom-bot-0001')).toBe(true)

    await waitFor(() => service.connectedBotIds().includes('wecom-bot-0001'), 3_000)
    expect(server.connections.at(-1)!.subscribeBody.at(-1)).toMatchObject({
      bot_id: 'wecom-bot-0001',
      secret: 'right-secret-aaaaaa'
    })
  })

  it('closes a connection created while the credential deletion is pending', async () => {
    const { service, credentialStore } = await setup()
    const saved = await credentialStore.saveBot({
      botId: 'bot-a',
      wecomBotId: 'late',
      secret: 'test-only'
    })
    const cleanup = service.forgetBot('bot-a')
    service.connectBot(saved)
    expect(service.getClient('late')).not.toBeNull()
    await cleanup
    expect(service.getClient('late')).toBeNull()
  })

  it('recovers a cardless deletion after an unreadable credential file is restored', async () => {
    const { service, credentialStore } = await setup()
    const file = credentialStore.path
    await credentialStore.saveBot({ botId: 'gone', wecomBotId: 'demo', secret: 'test-only' })
    await credentialStore.saveBot({ botId: 'other', wecomBotId: 'keep', secret: 'test-other' })
    const original = await readFile(file)
    await writeFile(file, 'unreadable')
    const finish = await prepareWeComRemoval(
      {
        wecomHost: service,
        wecomHostLifecycle: null,
        telegramHost: null,
        telegramHostLifecycle: null,
        larkHost: null
      },
      { id: 'gone' }
    )
    await finish?.()
    expect(await readFile(file, 'utf8')).toBe('unreadable')
    expect(await removalStaged(file, 'gone')).toBe(true)
    await writeFile(file, original)
    await service.syncSavedBots()
    expect(await credentialStore.getBot('demo')).toBeNull()
    expect((await credentialStore.getBot('keep'))?.botId).toBe('other')
    expect(await removalStaged(file, 'gone')).toBe(false)
    await credentialStore.saveBot({ botId: 'bot-a', wecomBotId: 'demo', secret: 'test-new' })
  })

  it('recovers interrupted deletes only for bots gone from the catalog', async () => {
    const { service, credentialStore } = await setup()
    const jobs = [
      {
        id: 'job',
        sender: 'owner',
        externalId: 'msg',
        text: 'check',
        due: Date.parse(FIXED_AT) + 60000,
        acknowledged: 0
      }
    ]
    for (const id of ['bot-a', 'gone', 'unmarked']) {
      await credentialStore.saveBot({ botId: id, wecomBotId: id, secret: 'test-only', jobs })
      if (id !== 'unmarked') {
        await stageWeComRemoval(credentialStore.path, id)
      }
    }
    await service.syncSavedBots()
    expect(await credentialStore.getBot('bot-a')).toMatchObject({ secret: 'test-only', jobs })
    expect(await credentialStore.getBot('gone')).toBeNull()
    expect(await credentialStore.getBot('unmarked')).toMatchObject({ jobs })
  })

  it('drops connections and saved Secrets when the Orca bot is deleted', async () => {
    const { server, service, credentialStore } = await setup()
    await credentialStore.saveBot({
      wecomBotId: 'wecom-bot-0001',
      secret: 'secret-0001-aaaaaaaa',
      botId: 'bot-a'
    })
    await service.syncSavedBots()
    await waitFor(() => service.connectedBotIds().length === 1)

    expect(await service.forgetBot('bot-a')).toEqual(['wecom-bot-0001'])
    expect(await credentialStore.getBot('wecom-bot-0001')).toBeNull()
    expect(service.connectedBotIds()).toEqual([])
    expect(server.connections).toHaveLength(1)
  })
})
