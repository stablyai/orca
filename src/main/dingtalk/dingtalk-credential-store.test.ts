import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
import { expectCredentialBytes, installTestSecretStore } from './__tests__/test-secret-store'
import { DingTalkCredentialStore } from './dingtalk-credential-store'

it('repairs unreadable ciphertext only when sealing works and protects a concurrent repair', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-dingtalk-repair-'))
  const store = new DingTalkCredentialStore(join(directory, 'apps.enc'))
  const app = {
    clientId: 'test-app',
    clientSecret: 'must-stay-sealed',
    installationId: randomUUID(),
    botId: 'bot'
  }
  try {
    const damaged = Buffer.from([0, 255, 1])
    await writeFile(store.path, damaged)
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => 'locked',
      encryptString: () => expect.fail('keychain locked'),
      decryptString: () => expect.fail('keychain locked')
    })
    await expect(store.overwriteWithApp(app)).rejects.toBeInstanceOf(CredentialDecryptionError)
    await expectCredentialBytes(store.path, damaged)
    installTestSecretStore()
    await Promise.all([store.overwriteWithApp(app), store.overwriteWithApp(null)])
    expect((await readFile(store.path)).includes(app.clientSecret)).toBe(false)
    expect(await store.list()).toEqual([app])
  } finally {
    _resetSecretStoreForTests()
    await rm(directory, { recursive: true, force: true })
  }
})
