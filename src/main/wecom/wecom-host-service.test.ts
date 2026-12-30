// Setup failures leave no unlinked installation and never drop a working connection.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import { BOT_MAX_CONNECTOR_WORKSPACES } from '#shared/bots/core/bot-record-schemas'
import { WECOM_CONNECT_ERRORS } from '#shared/connector-bot-wecom-contract'
import type { Bot } from '#shared/bot-types'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import { FakeWeComServer } from './__tests__/fake-wecom-server'
import { WeComCredentialStore } from './wecom-credential-store'
import { WeComHostService } from './wecom-host-service'
import { WeComStateStore } from './wecom-state-store'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const BOT_ID = 'test_wecom_bot'
const BOT: Bot = makeTestBot({ id: 'bot_1', name: 'Scout', wecomBots: [] })

describe('WeComHostService setup rollback', () => {
  let dir: string
  let server: FakeWeComServer
  let credentials: WeComCredentialStore
  let previous: PropertyDescriptor | undefined
  let updateBot: (id: string, updater: (saved: Bot) => Partial<Bot>) => Promise<unknown>

  const host = () =>
    new WeComHostService({
      userDataPath: dir,
      getBots: () => [BOT],
      seam: () => null,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused host stub.
      host: () => ({}) as never,
      updateBot: (id, updater) => updateBot(id, updater),
      credentialStore: credentials,
      stateStore: new WeComStateStore(':memory:'),
      wsUrl: server.url,
      limits: { handshakeTimeoutMs: 2_000, pingIntervalMs: 40, replyAckTimeoutMs: 500 }
    })

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-wecom-host-'))
    server = await FakeWeComServer.listen()
    credentials = new WeComCredentialStore(join(dir, 'bots.enc'))
    previous = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf8'),
      decryptString: (ciphertext: Buffer) => ciphertext.toString('utf8')
    })
    updateBot = async () => undefined
  })

  afterEach(async () => {
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previous ?? { value: undefined, writable: true, configurable: true }
    )
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('deletes the credential and socket when the link update fails', async () => {
    const service = host()
    updateBot = async () => {
      throw new Error('record_unavailable')
    }
    const input = { wecomBotId: BOT_ID, secret: 'TEST_ONLY_secret', botId: 'bot_1' }
    expect(await service.connectBot(input)).toEqual({ kind: 'connected' })
    await expect(service.saveBot(input)).rejects.toThrow('record_unavailable')
    expect(await credentials.getBot(BOT_ID)).toBeNull()
    expect(service.wsStateOf(BOT_ID)).toBe('disconnected')
    await service.stop()
  })

  it('restores the previous installation when a replacement link fails', async () => {
    const service = host()
    const first = { wecomBotId: BOT_ID, secret: 'TEST_ONLY_secret', botId: 'bot_1' }
    expect(await service.connectBot(first)).toEqual({ kind: 'connected' })
    await service.saveBot(first)
    updateBot = async () => {
      throw new Error('record_unavailable')
    }
    await expect(service.saveBot({ ...first, secret: 'TEST_ONLY_replacement' })).rejects.toThrow(
      'record_unavailable'
    )
    expect(await credentials.getBot(BOT_ID)).toMatchObject({ secret: 'TEST_ONLY_secret' })
    expect(service.wsStateOf(BOT_ID)).toBe('connected')
    await service.stop()
  })

  it('refuses a ninth link as the record edit is made and rolls back', async () => {
    const service = host()
    const input = { wecomBotId: BOT_ID, secret: 'TEST_ONLY_secret', botId: 'bot_1' }
    expect(await service.connectBot(input)).toEqual({ kind: 'connected' })
    const links = Array.from({ length: BOT_MAX_CONNECTOR_WORKSPACES }, (_, index) => ({
      wecomBotId: `other_${index}`
    }))
    updateBot = async (_id, updater) => updater(makeTestBot({ wecomBots: links }))
    await expect(service.saveBot(input)).rejects.toThrow(WECOM_CONNECT_ERRORS.tooManyLinks)
    expect(await credentials.getBot(BOT_ID)).toBeNull()
    expect(service.wsStateOf(BOT_ID)).toBe('disconnected')
    await service.stop()
  })

  it('does not restore a connection after shutdown', async () => {
    const service = host()
    const first = { wecomBotId: BOT_ID, secret: 'TEST_ONLY_secret', botId: 'bot_1' }
    expect(await service.connectBot(first)).toEqual({ kind: 'connected' })
    await service.saveBot(first)
    let release: (() => void) | null = null
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    updateBot = async () => {
      await gate
      throw new Error('record_unavailable')
    }
    const saving = service.saveBot({ ...first, secret: 'TEST_ONLY_replacement' })
    await service.stop()
    release!()
    await expect(saving).rejects.toThrow('record_unavailable')
    expect(service.wsStateOf(BOT_ID)).toBe('disconnected')
  })

  it('restores the previous connection when a replacement Secret is refused', async () => {
    const service = host()
    const first = { wecomBotId: BOT_ID, secret: 'TEST_ONLY_secret', botId: 'bot_1' }
    expect(await service.connectBot(first)).toEqual({ kind: 'connected' })
    server.refuseSubscribe()
    const outcome = await service.connectBot({ ...first, secret: 'TEST_ONLY_replacement' })
    expect(outcome).toMatchObject({ kind: 'auth_error' })
    expect(service.wsStateOf(BOT_ID)).toBe('connected')
    await service.stop()
  })
})
