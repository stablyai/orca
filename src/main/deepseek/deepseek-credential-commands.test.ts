import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'

const homeState = vi.hoisted(() => ({ dir: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return {
    ...actual,
    homedir: () => homeState.dir
  }
})

import {
  DEEPSEEK_API_KEY_ENVELOPE_PREFIX,
  deepSeekApiKeyEnvelopeFile,
  readSavedDeepSeekApiKey
} from './deepseek-api-key-store'
import {
  assertDeepSeekApiKeyOpensHere,
  getDeepSeekCredentialsStatus,
  saveDeepSeekApiKeyCredential
} from './deepseek-credential-commands'

describe('deepseek-credential-commands', () => {
  beforeEach(() => {
    homeState.dir = mkdtempSync(join(tmpdir(), 'orca-deepseek-cred-'))
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
      decryptString: (ciphertext) => {
        const text = ciphertext.toString('utf8')
        if (!text.startsWith('sealed:')) {
          throw new Error('foreign ciphertext')
        }
        return text.slice('sealed:'.length)
      },
      describeProtectionGap: () => null
    })
  })

  afterEach(() => {
    _resetSecretStoreForTests()
    vi.restoreAllMocks()
    rmSync(homeState.dir, { recursive: true, force: true })
  })

  it('allows local saveDeepSeekApiKeyCredential to replace a key sealed by another Orca app while assertDeepSeekApiKeyOpensHere still refuses paired writes', async () => {
    const keyPath = deepSeekApiKeyEnvelopeFile().path
    mkdirSync(dirname(keyPath), { recursive: true })
    writeFileSync(
      keyPath,
      `${DEEPSEEK_API_KEY_ENVELOPE_PREFIX}encrypted:${Buffer.from('other-app-seal', 'utf8').toString('base64')}`,
      'utf8'
    )

    expect(await getDeepSeekCredentialsStatus()).toMatchObject({
      apiKeyConfigured: true,
      apiKeyUnreadable: 'sealed-elsewhere'
    })
    await expect(assertDeepSeekApiKeyOpensHere()).rejects.toThrow(
      'The DeepSeek API key on this computer was saved by another Orca app here, which this one cannot read. Change it in that app, or forget it here first.'
    )

    const updated = await saveDeepSeekApiKeyCredential(null, 'sk-local-replacement')
    expect(updated).toMatchObject({
      apiKeyConfigured: true,
      apiKeyUnreadable: undefined
    })
    expect(await readSavedDeepSeekApiKey()).toBe('sk-local-replacement')
  })
})
