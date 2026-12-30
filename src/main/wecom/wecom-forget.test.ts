// A deleted bot's saved credentials and state go even when the lazy host never started.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import { WeComCredentialStore } from './wecom-credential-store'
import { forgetSavedWecomBot } from './wecom-forget'
import { WeComStateStore } from './wecom-state-store'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

describe('forgetSavedWecomBot', () => {
  let dir: string
  let previous: PropertyDescriptor | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-wecom-forget-'))
    previous = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf8'),
      decryptString: (ciphertext: Buffer) => ciphertext.toString('utf8')
    })
  })

  afterEach(() => {
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previous ?? { value: undefined, writable: true, configurable: true }
    )
    rmSync(dir, { recursive: true, force: true })
  })

  it('serializes two cleanups so neither deleted bot’s state survives', async () => {
    const path = join(dir, 'bots.enc')
    const credentials = new WeComCredentialStore(path)
    await credentials.saveBot({ wecomBotId: 'wecom_1', secret: 'TEST_ONLY_a', botId: 'bot_1' })
    await credentials.saveBot({ wecomBotId: 'wecom_2', secret: 'TEST_ONLY_b', botId: 'bot_2' })
    const state = new WeComStateStore(join(dir, 'state.json'))
    await state.load()
    state.recordPlace('wecom_1', 'wecom:wecom_1:u:u1', 'single', 'u1')
    state.recordPlace('wecom_2', 'wecom:wecom_2:u:u2', 'single', 'u2')
    await state.close()

    await Promise.all([forgetSavedWecomBot(path, 'bot_1'), forgetSavedWecomBot(path, 'bot_2')])
    expect(await credentials.listBots()).toEqual([])
    const after = new WeComStateStore(join(dir, 'state.json'))
    await after.load()
    expect(after.findPlace('wecom_1', 'wecom:wecom_1:u:u1')).toBeNull()
    expect(after.findPlace('wecom_2', 'wecom:wecom_2:u:u2')).toBeNull()
    await after.close()
  })

  it('keeps the credentials for a retry when the state snapshot cannot be read', async () => {
    const path = join(dir, 'bots.enc')
    const credentials = new WeComCredentialStore(path)
    await credentials.saveBot({ wecomBotId: 'wecom_1', secret: 'TEST_ONLY_a', botId: 'bot_1' })
    const statePath = join(dir, 'state.json')
    writeFileSync(
      statePath,
      JSON.stringify({ version: 2, seenMessages: [], seenPeople: [], places: [] })
    )
    await expect(forgetSavedWecomBot(path, 'bot_1')).rejects.toThrow('not loaded')
    expect(await credentials.listBots()).toMatchObject([{ wecomBotId: 'wecom_1' }])

    writeFileSync(
      statePath,
      JSON.stringify({ version: 1, seenMessages: [], seenPeople: [], places: [] })
    )
    expect(await forgetSavedWecomBot(path, 'bot_1')).toEqual(['wecom_1'])
    expect(await credentials.listBots()).toEqual([])
  })

  it('removes the deleted bot’s credentials and state, keeping another bot’s', async () => {
    const path = join(dir, 'bots.enc')
    const credentials = new WeComCredentialStore(path)
    await credentials.saveBot({ wecomBotId: 'wecom_1', secret: 'TEST_ONLY_a', botId: 'bot_1' })
    await credentials.saveBot({ wecomBotId: 'wecom_2', secret: 'TEST_ONLY_b', botId: 'bot_2' })
    const state = new WeComStateStore(join(dir, 'state.json'))
    await state.load()
    state.recordPlace('wecom_1', 'wecom:wecom_1:u:u1', 'single', 'u1')
    state.markMessageSeen('wecom_1', 'm1')
    await state.close()

    expect(await forgetSavedWecomBot(path, 'bot_1')).toEqual(['wecom_1'])
    expect(await credentials.listBots()).toMatchObject([{ wecomBotId: 'wecom_2' }])
    const after = new WeComStateStore(join(dir, 'state.json'))
    await after.load()
    expect(after.findPlace('wecom_1', 'wecom:wecom_1:u:u1')).toBeNull()
    expect(after.getLastInboundMessageAt('wecom_1')).toBeUndefined()
    await after.close()
  })
})
