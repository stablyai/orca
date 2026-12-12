import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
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
  clearDeepSeekApiKey,
  deepSeekApiKeyEnvelopeFile,
  hasDeepSeekApiKey,
  readDeepSeekApiKey,
  saveDeepSeekApiKey
} from './deepseek-api-key-store'
import { readDshDeepSeekApiKey, resolveDshCredentialsPath } from './dsh-credentials-file'

describe('DeepSeek unified API key store and DSH credentials sync', () => {
  const originalDeepSeekEnv = process.env.DEEPSEEK_API_KEY
  const originalDshHome = process.env.DSH_HOME

  beforeEach(() => {
    homeState.dir = mkdtempSync(join(tmpdir(), 'orca-deepseek-unified-'))
    delete process.env.DEEPSEEK_API_KEY
    delete process.env.DSH_HOME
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
    if (originalDeepSeekEnv === undefined) {
      delete process.env.DEEPSEEK_API_KEY
    } else {
      process.env.DEEPSEEK_API_KEY = originalDeepSeekEnv
    }
    if (originalDshHome === undefined) {
      delete process.env.DSH_HOME
    } else {
      process.env.DSH_HOME = originalDshHome
    }
    _resetSecretStoreForTests()
    vi.restoreAllMocks()
    rmSync(homeState.dir, { recursive: true, force: true })
  })

  it('mirrors save/rotate/clear into ~/.dsh/.credentials.yaml while preserving records and other refs', async () => {
    const credsPath = resolveDshCredentialsPath()
    mkdirSync(join(homeState.dir, '.dsh'), { recursive: true })
    writeFileSync(
      credsPath,
      [
        'version: 1',
        'refs:',
        '  OTHER_PROVIDER_KEY: "sk-other-keep"',
        'records:',
        '  deepseek/account:',
        '    kind: grant',
        '    payload:',
        '      token: keep-me',
        ''
      ].join('\n'),
      'utf8'
    )

    await saveDeepSeekApiKey('sk-first-key')
    expect(await readDeepSeekApiKey()).toEqual({ apiKey: 'sk-first-key', source: 'saved' })
    expect(await readDshDeepSeekApiKey()).toBe('sk-first-key')

    const afterSave = parse(readFileSync(credsPath, 'utf8')) as Record<string, unknown>
    expect(afterSave).toEqual({
      version: 1,
      refs: {
        OTHER_PROVIDER_KEY: 'sk-other-keep',
        DEEPSEEK_API_KEY: 'sk-first-key'
      },
      records: {
        'deepseek/account': {
          kind: 'grant',
          payload: { token: 'keep-me' }
        }
      }
    })

    await saveDeepSeekApiKey('sk-rotated-key')
    expect(await readDeepSeekApiKey()).toEqual({ apiKey: 'sk-rotated-key', source: 'saved' })
    expect(await readDshDeepSeekApiKey()).toBe('sk-rotated-key')

    await clearDeepSeekApiKey()
    expect(await readDeepSeekApiKey()).toEqual({ apiKey: null, source: null })
    expect(await readDshDeepSeekApiKey()).toBeNull()

    const afterClear = parse(readFileSync(credsPath, 'utf8')) as Record<string, unknown>
    expect(afterClear).toEqual({
      version: 1,
      refs: {
        OTHER_PROVIDER_KEY: 'sk-other-keep'
      },
      records: {
        'deepseek/account': {
          kind: 'grant',
          payload: { token: 'keep-me' }
        }
      }
    })
  })

  it('falls back to ~/.dsh/.credentials.yaml before env, while still rejecting corrupted Orca envelopes', async () => {
    process.env.DEEPSEEK_API_KEY = 'sk-from-env'
    expect(await readDeepSeekApiKey()).toEqual({ apiKey: 'sk-from-env', source: 'env' })

    const credsPath = resolveDshCredentialsPath()
    mkdirSync(join(homeState.dir, '.dsh'), { recursive: true })
    writeFileSync(credsPath, 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: "sk-from-dsh"\n', 'utf8')

    expect(await hasDeepSeekApiKey()).toBe(true)
    expect(await readDeepSeekApiKey()).toEqual({ apiKey: 'sk-from-dsh', source: 'saved' })

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mkdirSync(join(homeState.dir, '.orca'), { recursive: true })
    writeFileSync(
      deepSeekApiKeyEnvelopeFile().path,
      `orca-deepseek-api-key:v1:encrypted:${Buffer.from('foreign-seal', 'utf8').toString('base64')}`,
      'utf8'
    )
    await expect(readDeepSeekApiKey()).rejects.toThrow('DeepSeek API key could not be decrypted')
    errorSpy.mockRestore()
  })

  it('upgrades a flat pre-release .credentials.yaml document to version 1 without dropping entries', async () => {
    const credsPath = resolveDshCredentialsPath()
    mkdirSync(join(homeState.dir, '.dsh'), { recursive: true })
    writeFileSync(credsPath, 'OPENAI_API_KEY: "sk-keep-flat"\n', 'utf8')

    await saveDeepSeekApiKey('sk-new-v1')

    const parsed = parse(readFileSync(credsPath, 'utf8')) as Record<string, unknown>
    expect(parsed).toEqual({
      version: 1,
      refs: {
        OPENAI_API_KEY: 'sk-keep-flat',
        DEEPSEEK_API_KEY: 'sk-new-v1'
      }
    })
  })
})
