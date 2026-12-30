import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
import { WeComCredentialStore } from './wecom-credential-store'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function xor(data: Buffer): Buffer {
  const out = Buffer.alloc(data.length)
  for (let i = 0; i < data.length; i += 1) {
    out[i] = data[i]! ^ 0x5a
  }
  return out
}

describe('WeComCredentialStore', () => {
  const dirs: string[] = []
  let previous: PropertyDescriptor | undefined

  beforeEach(() => {
    previous = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (plaintext) =>
        Buffer.concat([Buffer.from('ENC:'), xor(Buffer.from(plaintext, 'utf8'))]),
      decryptString: (ciphertext) => xor(ciphertext.subarray(4)).toString('utf8')
    })
  })

  afterEach(() => {
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previous ?? { value: undefined, writable: true, configurable: true }
    )
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  const store = () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-wecom-store-'))
    dirs.push(dir)
    return new WeComCredentialStore(join(dir, 'bots.enc'))
  }

  it('seals the Secret, never writes it in the clear, and keeps one installation id per bot', async () => {
    const file = store()
    const saved = await file.saveBot({
      wecomBotId: 'bot_1',
      secret: 'TEST_ONLY_secret',
      botId: 'orca_1'
    })
    const raw = readFileSync(file.path)
    expect(raw.toString('latin1')).not.toContain('TEST_ONLY_secret')
    if (process.platform !== 'win32') {
      expect((statSync(file.path).mode & 0o777).toString(8)).toBe('600')
    }

    const rotated = await file.saveBot({
      wecomBotId: 'bot_1',
      secret: 'TEST_ONLY_rotated',
      botId: 'orca_1'
    })
    expect(rotated.installationId).toBe(saved.installationId)
    expect(await file.getBot('bot_1')).toMatchObject({
      secret: 'TEST_ONLY_rotated',
      botId: 'orca_1'
    })
  })

  it('updates the owner without touching the Secret, and removes by bot', async () => {
    const file = store()
    await file.saveBot({ wecomBotId: 'bot_1', secret: 'TEST_ONLY_secret', botId: 'orca_1' })
    await file.saveBot({ wecomBotId: 'bot_2', secret: 'TEST_ONLY_other', botId: 'orca_1' })
    const next = await file.updateBot('bot_1', { ownerWeComUserId: 'u9' })
    expect(next).toMatchObject({ ownerWeComUserId: 'u9', secret: 'TEST_ONLY_secret' })
    expect(await file.deleteBotsForBot('orca_1')).toEqual(['bot_1', 'bot_2'])
    expect(await file.listBots()).toEqual([])
  })

  it('reports a damaged file as undecryptable instead of overwriting it', async () => {
    const file = store()
    await file.saveBot({ wecomBotId: 'bot_1', secret: 'TEST_ONLY_secret', botId: 'orca_1' })
    writeFileSync(file.path, Buffer.alloc(64, 0x7f))
    await expect(file.listBots()).rejects.toBeInstanceOf(CredentialDecryptionError)
    await expect(
      file.saveBot({ wecomBotId: 'bot_2', secret: 'x', botId: 'o' })
    ).rejects.toBeInstanceOf(CredentialDecryptionError)
  })
})
