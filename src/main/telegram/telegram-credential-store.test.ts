import {
  setRequireOsBackedCredentialProtectionResolver,
  _resetRequireOsBackedCredentialProtectionForTests
} from '../../shared/secure-storage/credential-protection-requirement'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
import {
  defaultTelegramCredentialStorePath,
  TelegramCredentialStore
} from './telegram-credential-store'
import { TelegramHostService } from './telegram-host-service'
import { defaultTelegramStatePath } from './telegram-state-store'

const APP_ENV_SLOT = Symbol.for('orca.host.appEnvironment')
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const FAKE_TOKEN_SCOUT = ['100001001', `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const FAKE_TOKEN_PIP = ['100002002', `TEST_ONLY_pip_${'b'.repeat(22)}`].join(':')

function xorBuffer(data: Buffer): Buffer {
  const out = Buffer.alloc(data.length)
  for (let i = 0; i < data.length; i += 1) {
    out[i] = data[i]! ^ 0x5a
  }
  return out
}

describe('TelegramCredentialStore', () => {
  const dirs: string[] = []
  let previousSecretStore: PropertyDescriptor | undefined
  let previousAppEnv: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    previousAppEnv = Object.getOwnPropertyDescriptor(globalThis, APP_ENV_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (plaintext) =>
        Buffer.concat([Buffer.from('ENC:'), xorBuffer(Buffer.from(plaintext, 'utf-8'))]),
      decryptString: (ciphertext) => {
        if (!ciphertext.subarray(0, 4).equals(Buffer.from('ENC:'))) {
          throw new Error('bad ciphertext')
        }
        return xorBuffer(ciphertext.subarray(4)).toString('utf-8')
      }
    })
  })

  afterEach(() => {
    _resetRequireOsBackedCredentialProtectionForTests()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    Object.defineProperty(
      globalThis,
      APP_ENV_SLOT,
      previousAppEnv ?? { value: undefined, writable: true, configurable: true }
    )
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeStore(): { store: TelegramCredentialStore; filePath: string } {
    const dir = mkdtempSync(join(tmpdir(), 'telegram-cred-store-'))
    dirs.push(dir)
    const filePath = join(dir, 'telegram', 'bots.enc')
    return { store: new TelegramCredentialStore(filePath), filePath }
  }

  it('removes one stored bot when protection is required but unavailable', async () => {
    const { store } = makeStore()
    await store.saveBot({
      telegramBotId: '100001001',
      botToken: FAKE_TOKEN_SCOUT,
      botUsername: 'scout',
      botId: 'a'
    })
    await store.saveBot({
      telegramBotId: '100002002',
      botToken: FAKE_TOKEN_PIP,
      botUsername: 'pip',
      botId: 'b'
    })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    await expect(store.deleteBot('100001001')).resolves.toBe(true)
    expect((await store.listBots()).map((bot) => bot.telegramBotId)).toEqual(['100002002'])
  })

  it('encrypts tokens on disk and round-trips reads and updates', async () => {
    const { store, filePath } = makeStore()

    await store.saveBot({
      telegramBotId: '100001001',
      botToken: FAKE_TOKEN_SCOUT,
      botUsername: 'scout_a8f29c_bot',
      botName: 'Scout',
      botId: 'bot-scout',
      ownerUserId: '500001',
      ownerName: 'Maya Lin',
      ownerUsername: 'mayalin',
      canReadAllGroupMessages: false,
      canJoinGroups: true
    })

    const rawOnDisk = readFileSync(filePath)
    expect(rawOnDisk.toString('utf-8')).not.toContain(FAKE_TOKEN_SCOUT)
    expect(rawOnDisk.subarray(0, 4).toString('utf-8')).toBe('ENC:')
    if (process.platform !== 'win32') {
      expect(statSync(filePath).mode & 0o777).toBe(0o600)
    }

    const loaded = await store.getBot('100001001')
    expect(loaded).toMatchObject({
      telegramBotId: '100001001',
      botToken: FAKE_TOKEN_SCOUT,
      botUsername: 'scout_a8f29c_bot',
      botId: 'bot-scout',
      ownerUserId: '500001',
      ownerName: 'Maya Lin',
      ownerUsername: 'mayalin',
      canReadAllGroupMessages: false,
      canJoinGroups: true
    })

    const updated = await store.updateBot('100001001', { canReadAllGroupMessages: true })
    expect(updated?.canReadAllGroupMessages).toBe(true)
    expect((await store.getBot('100001001'))?.canReadAllGroupMessages).toBe(true)
  })

  it('deletes all Telegram entries for a removed bot and unlinks the file when empty', async () => {
    const { store, filePath } = makeStore()

    await store.saveBot({
      telegramBotId: '100001001',
      botToken: FAKE_TOKEN_SCOUT,
      botUsername: 'scout_a8f29c_bot',
      botId: 'bot-scout'
    })
    await store.saveBot({
      telegramBotId: '100002002',
      botToken: FAKE_TOKEN_PIP,
      botUsername: 'pip_b9e12d_bot',
      botId: 'bot-pip'
    })

    expect(await store.deleteBotsForBot('bot-scout')).toEqual(['100001001'])
    expect(await store.getBot('100001001')).toBeNull()
    expect(await store.getBotsForBot('bot-pip')).toHaveLength(1)
    expect(existsSync(filePath)).toBe(true)

    expect(await store.deleteBot('100002002')).toBe(true)
    expect(await store.listBots()).toEqual([])
    expect(existsSync(filePath)).toBe(false)
  })

  it('raises CredentialDecryptionError when the encrypted file is corrupt', async () => {
    const { store, filePath } = makeStore()
    await store.saveBot({
      telegramBotId: '100001001',
      botToken: FAKE_TOKEN_SCOUT,
      botUsername: 'scout_a8f29c_bot',
      botId: 'bot-scout'
    })
    writeFileSync(filePath, Buffer.from('corrupt-bytes'))

    await expect(store.listBots()).rejects.toThrow(CredentialDecryptionError)
  })

  it('refuses a newer credential file version without overwriting it', async () => {
    const { store, filePath } = makeStore()
    await store.saveBot({
      telegramBotId: '100001001',
      botToken: FAKE_TOKEN_SCOUT,
      botUsername: 'scout_a8f29c_bot',
      botId: 'bot-scout'
    })
    const futurePayload = Buffer.concat([
      Buffer.from('ENC:'),
      xorBuffer(Buffer.from(JSON.stringify({ version: 99, bots: {} }), 'utf-8'))
    ])
    writeFileSync(filePath, futurePayload)

    await expect(store.listBots()).rejects.toThrow(CredentialDecryptionError)
    await expect(
      store.saveBot({
        telegramBotId: '100002002',
        botToken: FAKE_TOKEN_PIP,
        botUsername: 'pip_b9e12d_bot',
        botId: 'bot-pip'
      })
    ).rejects.toThrow(CredentialDecryptionError)
    expect(readFileSync(filePath).equals(futurePayload)).toBe(true)
  })

  it('keeps standard-profile Telegram credential and state paths under ~/.orca/telegram', () => {
    const fakeAppData = join(tmpdir(), 'orca-app-data-standard-telegram')
    setAppEnvironment({
      getPath: (name) => (name === 'appData' ? fakeAppData : join(fakeAppData, 'Orca')),
      getAppPath: () => fakeAppData,
      getVersion: () => '0.0.0-test',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })

    for (const userDataPath of [
      join(fakeAppData, 'Orca'),
      join(fakeAppData, 'orca-dev'),
      join(homedir(), '.orca')
    ]) {
      expect(defaultTelegramCredentialStorePath(userDataPath)).toBe(
        join(homedir(), '.orca', 'telegram', 'bots.enc')
      )
      expect(defaultTelegramStatePath(userDataPath)).toBe(
        join(homedir(), '.orca', 'telegram', 'state.json')
      )
      const service = new TelegramHostService({
        userDataPath,
        getBots: () => [],
        seam: () => null,
        host: () => ({}),
        isEnabled: () => false
      })
      expect(service.credentialStore.path).toBe(join(homedir(), '.orca', 'telegram', 'bots.enc'))
      expect(service.stateStore.path).toBe(join(homedir(), '.orca', 'telegram', 'state.json'))
      service.stop()
    }
  })

  it('isolates non-standard profile Telegram stores under <userData>/telegram', async () => {
    const isolatedDir = mkdtempSync(join(tmpdir(), 'telegram-isolated-profile-'))
    dirs.push(isolatedDir)

    const service = new TelegramHostService({
      userDataPath: isolatedDir,
      getBots: () => [],
      seam: () => null,
      host: () => ({}),
      isEnabled: () => false
    })
    try {
      expect(service.credentialStore.path).toBe(join(isolatedDir, 'telegram', 'bots.enc'))
      expect(service.stateStore.path).toBe(join(isolatedDir, 'telegram', 'state.json'))

      await service.credentialStore.saveBot({
        telegramBotId: '100001001',
        botToken: FAKE_TOKEN_SCOUT,
        botUsername: 'scout_isolated_bot',
        botId: 'bot-isolated'
      })
      await service.stateStore.setOffset('100001001', 12)
      await service.stateStore.flush()

      expect(existsSync(join(isolatedDir, 'telegram', 'bots.enc'))).toBe(true)
      expect(existsSync(join(isolatedDir, 'telegram', 'state.json'))).toBe(true)
    } finally {
      service.stop()
    }
  })
})
