import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'

const homeState = vi.hoisted(() => ({ dir: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return { ...actual, homedir: () => homeState.dir }
})

import { deepSeekApiKeyEnvelopeFile } from './deepseek-api-key-store'
import { assertDeepSeekApiKeyOpensHere } from './deepseek-credential-commands'

function writeEnvelope(kind: string, payload: string): void {
  const { path } = deepSeekApiKeyEnvelopeFile()
  mkdirSync(join(homeState.dir, '.orca'), { recursive: true })
  writeFileSync(
    path,
    `orca-deepseek-api-key:v1:${kind}:${Buffer.from(payload, 'utf8').toString('base64')}`,
    'utf8'
  )
}

describe('assertDeepSeekApiKeyOpensHere with os-sealed envelopes', () => {
  beforeEach(() => {
    homeState.dir = mkdtempSync(join(tmpdir(), 'orca-deepseek-guard-'))
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
      decryptString: (cipher) => {
        const text = cipher.toString('utf8')
        if (!text.startsWith('sealed:')) {
          throw new Error('foreign ciphertext')
        }
        return text.slice('sealed:'.length)
      },
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' })
    })
  })

  afterEach(() => {
    _resetSecretStoreForTests()
    rmSync(homeState.dir, { recursive: true, force: true })
  })

  it('accepts a decryptable os-sealed key and refuses a foreign one', async () => {
    writeEnvelope('os-sealed', 'sealed:fixture-key')
    await expect(assertDeepSeekApiKeyOpensHere()).resolves.toBeUndefined()

    writeEnvelope('os-sealed', 'other-app-seal')
    await expect(assertDeepSeekApiKeyOpensHere()).rejects.toThrow('saved by another Orca app')
  })
})
