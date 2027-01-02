import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getSecretStore, setSecretStore } from '#shared/secure-storage/secret-store'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
import { TelegramCredentialStore } from './telegram-credential-store'
import { TelegramHostService } from './telegram-host-service'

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

function useKeyStore(key = 'v10:', isUnlocked = true): void {
  setSecretStore({
    isEncryptionAvailable: () => isUnlocked,
    describeProtectionGap: () => null,
    encryptString: (plaintext) =>
      Buffer.concat([Buffer.from(key), xorBuffer(Buffer.from(plaintext, 'utf-8'))]),
    decryptString: (ciphertext) => {
      if (!ciphertext.subarray(0, 4).equals(Buffer.from(key))) {
        throw new Error('bad ciphertext')
      }
      return xorBuffer(ciphertext.subarray(4)).toString('utf-8')
    }
  })
}

describe('TelegramCredentialStore', () => {
  const dirs: string[] = []
  let previousSecretStore: PropertyDescriptor | undefined
  let previousAppEnv: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    previousAppEnv = Object.getOwnPropertyDescriptor(globalThis, APP_ENV_SLOT)
    useKeyStore()
  })

  afterEach(() => {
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
    expect(rawOnDisk.subarray(0, 4).toString('utf-8')).toBe('v10:')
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
      Buffer.from('v10:'),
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

  it('never loses the other bots when a bot is connected over a file that did not open', async () => {
    const { store, filePath } = makeStore()
    const bot = (telegramBotId: string, botToken: string) => ({
      telegramBotId,
      botToken,
      botUsername: `b${telegramBotId}_bot`,
      botId: `bot-${telegramBotId}`
    })
    const ids = async () => (await store.listBots()).map((entry) => entry.telegramBotId)
    const files = () => readdirSync(dirname(filePath))
    const scout = bot('100001001', FAKE_TOKEN_SCOUT)
    const pip = bot('100002002', FAKE_TOKEN_PIP)
    await store.saveBot(scout)
    const old = readFileSync(filePath)

    useKeyStore('v10:', false)
    await expect(store.overwriteWithBot(pip)).rejects.toThrow(CredentialDecryptionError)
    expect(readFileSync(filePath).equals(old)).toBe(true)
    expect(files()).toEqual(['bots.enc'])

    useKeyStore()
    await store.overwriteWithBot(pip)
    expect(await ids()).toEqual(['100001001', '100002002'])
    expect(files()).toEqual(['bots.enc'])

    const both = readFileSync(filePath)
    useKeyStore('v11:')
    await store.overwriteWithBot(pip)
    expect(await ids()).toEqual(['100002002'])
    const copies = files().filter((name) => /^bots\.enc\.corrupt-[0-9a-f]{16}$/u.test(name))
    expect(copies).toHaveLength(1)
    const copy = join(dirname(filePath), copies[0]!)
    expect(readFileSync(copy).equals(both)).toBe(true)
    if (process.platform !== 'win32') {
      expect(statSync(copy).mode & 0o777).toBe(0o600)
    }
  })

  it('never stores logins unsealed when it replaces a file that did not open', async () => {
    const { store, filePath } = makeStore()
    const pip = {
      telegramBotId: '100002002',
      botToken: FAKE_TOKEN_PIP,
      botUsername: 'pip_b9e12d_bot',
      botId: 'bot-pip'
    }
    const contents = () =>
      readdirSync(dirname(filePath)).map((name) => readFileSync(join(dirname(filePath), name)))
    await store.saveBot({ ...pip, telegramBotId: '100001001', botToken: FAKE_TOKEN_SCOUT })
    const old = readFileSync(filePath)

    // Locks once the old file was found not to open and can be copied.
    useKeyStore('v11:')
    let asked = 0
    setSecretStore({ ...getSecretStore(), isEncryptionAvailable: () => (asked += 1) < 3 })
    await expect(store.overwriteWithBot(pip)).rejects.toThrow(CredentialDecryptionError)
    expect(contents()).toEqual([old, old])

    rmSync(filePath)
    useKeyStore('v11:', false)
    await expect(store.overwriteWithBot(pip)).rejects.toThrow(CredentialDecryptionError)
    expect(existsSync(filePath)).toBe(false)

    // Damaged text from a time without a key store.
    useKeyStore('v11:')
    const text = Buffer.from(`{"version":1,"bots":{"1":{"botToken":"${FAKE_TOKEN_SCOUT}`)
    const damagedTexts = [
      Buffer.concat([Buffer.of(0), text.subarray(1), Buffer.of(0xff)]),
      Buffer.concat([text, Buffer.of(0)]),
      Buffer.concat([Buffer.from('v10'), text]),
      Buffer.concat([Buffer.from('v10\n'), text.subarray(1)]),
      Buffer.concat([Buffer.from('v10'), text, Buffer.of(0)])
    ]
    for (const damaged of damagedTexts) {
      writeFileSync(filePath, damaged)
      await store.overwriteWithBot(pip)
      expect(contents().some((raw) => raw.includes(FAKE_TOKEN_SCOUT))).toBe(false)
      const opened = contents()
        .filter((raw) => !raw.equals(old))
        .map((raw) => getSecretStore().decryptString(raw))
      expect(opened).toContain(damaged.toString('base64'))
    }
    expect(contents()).toHaveLength(7)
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

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'rejects reads when the credential folder is inaccessible instead of returning empty',
    async () => {
      const { store, filePath } = makeStore()
      await store.saveBot({
        telegramBotId: '100001001',
        botToken: FAKE_TOKEN_SCOUT,
        botUsername: 'scout_a8f29c_bot',
        botId: 'bot-scout'
      })

      const storeDir = dirname(filePath)
      chmodSync(storeDir, 0o000)
      try {
        await expect(store.listBots()).rejects.toMatchObject({ code: 'EACCES' })
      } finally {
        chmodSync(storeDir, 0o700)
      }

      expect((await store.listBots()).map((entry) => entry.telegramBotId)).toEqual(['100001001'])
    }
  )
})
