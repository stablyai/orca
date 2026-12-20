import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  _resetRequireOsBackedCredentialProtectionForTests,
  setRequireOsBackedCredentialProtectionResolver
} from '../../shared/secure-storage/credential-protection-requirement'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import { ANTIGRAVITY_CHAT_HOME_FOLDER } from './antigravity-chat-home'
import { saveAntigravityChatApiKey } from './antigravity-chat-api-key-store'

let dir = ''

function installStore(mockKeychain: boolean): void {
  const store: SecretStore = {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
    decryptString: (cipher) => cipher.toString('utf8').slice('sealed:'.length),
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' }),
    mockKeychain: () => mockKeychain
  }
  setSecretStore(store)
}

describe('saveAntigravityChatApiKey mock keychain policy', () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-agy-chat-key-'))
    setAppEnvironment({
      getPath: () => dir,
      getAppPath: () => dir,
      getVersion: () => '0.0.0',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => [],
      getBrowserRendererPids: () => new Set()
    })
  })

  afterEach(() => {
    _resetRequireOsBackedCredentialProtectionForTests()
    _resetSecretStoreForTests()
    rmSync(dir, { recursive: true, force: true })
  })

  it('refuses to save under a mock keychain only when OS-backed protection is required', async () => {
    installStore(true)
    setRequireOsBackedCredentialProtectionResolver(() => true)
    await expect(saveAntigravityChatApiKey('gemini-fixture-key')).rejects.toThrow(
      "can't encrypt saved keys"
    )
    expect(existsSync(join(dir, ANTIGRAVITY_CHAT_HOME_FOLDER, 'gemini-api-key.enc'))).toBe(false)

    setRequireOsBackedCredentialProtectionResolver(() => false)
    await saveAntigravityChatApiKey('gemini-fixture-key')
    expect(existsSync(join(dir, ANTIGRAVITY_CHAT_HOME_FOLDER, 'gemini-api-key.enc'))).toBe(true)
  })
})
