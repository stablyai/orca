import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
import { WeComCredentialStore } from './wecom-credential-store'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function xorBuffer(data: Buffer): Buffer {
  const out = Buffer.alloc(data.length)
  for (let index = 0; index < data.length; index += 1) {
    out[index] = data[index]! ^ 0x5a
  }
  return out
}

describe('WeComCredentialStore', () => {
  const dirs: string[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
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
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeStore(): { store: WeComCredentialStore; filePath: string } {
    const dir = mkdtempSync(join(tmpdir(), 'wecom-cred-'))
    dirs.push(dir)
    const filePath = join(dir, 'wecom', 'bots.enc')
    return { store: new WeComCredentialStore(filePath), filePath }
  }

  it('round-trips a __proto__ registration and its pending unlink across unrelated writes', async () => {
    const { store } = makeStore()
    await store.saveBot({ botId: 'bot', wecomBotId: '__proto__', secret: 'test-only' })
    await store.saveBot({ botId: 'other', wecomBotId: 'second', secret: 'test-other' })
    expect((await store.getBot('__proto__'))?.botId).toBe('bot')
    await store.beginUnlink('bot', '__proto__')
    expect((await store.pendingUnlinks())['__proto__']).toBe('bot')
    expect((await store.getBot('second'))?.botId).toBe('other')
  })

  it('refuses to save a connection without encryption', async () => {
    const { store, filePath } = makeStore()
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: () => Buffer.alloc(0),
      decryptString: () => ''
    })
    await expect(
      store.saveBot({ wecomBotId: 'sample', botId: 'bot', secret: '{{SECRET_l1u1zev9}}' })
    ).rejects.toBeInstanceOf(CredentialDecryptionError)
    expect(existsSync(filePath)).toBe(false)
  })

  it('seals the Secret on disk and keeps every other field readable', async () => {
    const { store, filePath } = makeStore()

    await store.saveBot({
      wecomBotId: 'wecom-bot-0001',
      secret: 'top-secret-value-0001',
      botId: 'bot-scout',
      ownerWecomUserId: 'zhangsan',
      ownerName: 'Zhang San',
      botName: 'Scout'
    })

    const raw = readFileSync(filePath)
    expect(raw.toString('utf-8')).not.toContain('top-secret-value-0001')
    expect(raw.subarray(0, 4).toString('utf-8')).toBe('ENC:')
    if (process.platform !== 'win32') {
      expect(statSync(filePath).mode & 0o777).toBe(0o600)
    }

    expect(await store.getBot('wecom-bot-0001')).toMatchObject({
      wecomBotId: 'wecom-bot-0001',
      secret: 'top-secret-value-0001',
      botId: 'bot-scout',
      ownerWecomUserId: 'zhangsan'
    })
  })

  it('scopes deletes to one bot and unlinks the file when the last one goes', async () => {
    const { store, filePath } = makeStore()
    await store.saveBot({ wecomBotId: 'wecom-bot-0001', secret: 's1-aaaaaaaaaaaa', botId: 'bot-a' })
    await store.saveBot({ wecomBotId: 'wecom-bot-0002', secret: 's2-bbbbbbbbbbbb', botId: 'bot-b' })

    expect(await store.deleteBotsForBot('bot-a')).toEqual(['wecom-bot-0001'])
    expect(await store.getBot('wecom-bot-0002')).not.toBeNull()

    await store.deleteBot('wecom-bot-0002')
    expect(existsSync(filePath)).toBe(false)
  })

  it('keeps a concurrently confirmed owner when rotating a stale credential', async () => {
    const { store } = makeStore()
    const before = await store.saveBot({ botId: 'bot', wecomBotId: 'example', secret: 'one' })
    await store.updateBot('example', { ownerWecomUserId: 'owner' })
    const after = await store.saveBot({ ...before, secret: 'two' })
    expect(after.ownerWecomUserId).toBe('owner')
  })

  it('reports an unreadable store as a decryption failure instead of an empty one', async () => {
    const { store, filePath } = makeStore()
    await store.saveBot({ wecomBotId: 'wecom-bot-0001', secret: 's1-aaaaaaaaaaaa', botId: 'bot-a' })
    writeFileSync(filePath, 'not-ours')

    await expect(store.getBot('wecom-bot-0001')).rejects.toBeInstanceOf(CredentialDecryptionError)
  })

  it('never replaces unreadable credentials during setup', async () => {
    const { store, filePath } = makeStore()
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, 'not-ours')

    await expect(
      store.saveBot({
        wecomBotId: 'wecom-bot-0009',
        secret: 'rec-secret-00000009',
        botId: 'bot-a'
      })
    ).rejects.toBeInstanceOf(CredentialDecryptionError)
    expect(readFileSync(filePath, 'utf8')).toBe('not-ours')
  })
})
