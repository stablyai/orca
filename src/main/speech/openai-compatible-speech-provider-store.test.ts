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

import {
  canReadOpenAiCompatibleSpeechProvider,
  openAiCompatibleSpeechProviderEnvelopeFile
} from './openai-compatible-speech-provider-store'

const PROVIDER_JSON = JSON.stringify({
  baseUrl: 'https://example.test/v1',
  model: 'whisper-fixture',
  apiKey: 'fixture-key'
})

describe('canReadOpenAiCompatibleSpeechProvider with os-sealed envelopes', () => {
  beforeEach(() => {
    homeState.dir = mkdtempSync(join(tmpdir(), 'orca-speech-provider-'))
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

  it('reports ready for a decryptable os-sealed provider and not for a foreign one', async () => {
    const { path, envelopePrefix } = openAiCompatibleSpeechProviderEnvelopeFile()
    mkdirSync(join(homeState.dir, '.orca'), { recursive: true })
    const write = (payload: string) =>
      writeFileSync(
        path,
        `${envelopePrefix}os-sealed:${Buffer.from(payload, 'utf8').toString('base64')}`,
        'utf8'
      )

    write(`sealed:${PROVIDER_JSON}`)
    await expect(canReadOpenAiCompatibleSpeechProvider()).resolves.toBe(true)

    write('other-app-seal')
    await expect(canReadOpenAiCompatibleSpeechProvider()).resolves.toBe(false)
  })
})
