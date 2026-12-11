import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  canReadDoubaoSpeechCredentials,
  clearDoubaoSpeechCredentials,
  doubaoSpeechCredentialEnvelopeFile,
  hasDoubaoSpeechCredentials,
  readDoubaoSpeechCredentials,
  resolveDoubaoSpeechCredentialInput,
  saveDoubaoSpeechCredentials,
  summarizeDoubaoSpeechCredentials
} from './doubao-speech-credential-store'

const apiKeyInput = {
  authMode: 'api-key' as const,
  apiKey: 'doubao-api-secret-value',
  appKey: '',
  accessKey: '',
  resourceId: 'volc.seedasr.sauc.duration'
}

describe('Doubao speech credential store', () => {
  beforeEach(() => {
    homeState.dir = mkdtempSync(join(tmpdir(), 'orca-doubao-credentials-'))
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
      decryptString: (ciphertext) => {
        const value = ciphertext.toString('utf8')
        if (!value.startsWith('sealed:')) {
          throw new Error('foreign ciphertext')
        }
        return value.slice('sealed:'.length)
      },
      describeProtectionGap: () => null
    })
  })

  afterEach(() => {
    _resetSecretStoreForTests()
    vi.restoreAllMocks()
    rmSync(homeState.dir, { recursive: true, force: true })
  })

  it('seals all credentials together and returns only a safe summary', async () => {
    const credentials = await resolveDoubaoSpeechCredentialInput(apiKeyInput)
    await saveDoubaoSpeechCredentials(credentials)
    const envelope = readFileSync(doubaoSpeechCredentialEnvelopeFile().path, 'utf8')
    const summary = await summarizeDoubaoSpeechCredentials()

    expect(envelope).toContain('orca-doubao-speech:v1:encrypted:')
    expect(envelope).not.toContain(apiKeyInput.apiKey)
    expect(await readDoubaoSpeechCredentials()).toEqual(credentials)
    expect(summary).toEqual({
      authMode: 'api-key',
      resourceId: 'volc.seedasr.sauc.duration',
      configured: true
    })
    expect(JSON.stringify(summary)).not.toContain(apiKeyInput.apiKey)
    expect(await canReadDoubaoSpeechCredentials()).toBe(true)
  })

  it('retains saved secrets when only the resource ID changes in the same auth mode', async () => {
    await saveDoubaoSpeechCredentials(apiKeyInput)
    const resolved = await resolveDoubaoSpeechCredentialInput({
      ...apiKeyInput,
      apiKey: '',
      resourceId: 'volc.seedasr.sauc.concurrent'
    })

    expect(resolved).toEqual({
      ...apiKeyInput,
      resourceId: 'volc.seedasr.sauc.concurrent'
    })
  })

  it('rejects an invalid replacement API key instead of retaining the saved key', async () => {
    await saveDoubaoSpeechCredentials(apiKeyInput)

    await expect(
      resolveDoubaoSpeechCredentialInput({ ...apiKeyInput, apiKey: 'x'.repeat(4097) })
    ).rejects.toThrow('Doubao speech credentials are invalid')
    expect(await readDoubaoSpeechCredentials()).toEqual(apiKeyInput)
  })

  it('rejects missing mode credentials and resource IDs that could inject headers', async () => {
    await expect(
      resolveDoubaoSpeechCredentialInput({
        authMode: 'app-token',
        apiKey: '',
        appKey: 'app-id',
        accessKey: '',
        resourceId: 'volc.seedasr.sauc.duration'
      })
    ).rejects.toThrow('Enter the Doubao App ID and access token')
    await expect(
      resolveDoubaoSpeechCredentialInput({
        ...apiKeyInput,
        resourceId: 'resource\r\nX-Api-Key: stolen'
      })
    ).rejects.toThrow('Enter a valid Doubao resource ID')
  })

  it('rejects a saved credential envelope that does not match its schema', async () => {
    const raw = Buffer.from(JSON.stringify({ authMode: 'unsupported' })).toString('base64')
    await mkdirSync(join(homeState.dir, '.orca'), { recursive: true })
    writeFileSync(
      doubaoSpeechCredentialEnvelopeFile().path,
      `orca-doubao-speech:v1:plaintext:${raw}`
    )

    await expect(readDoubaoSpeechCredentials()).rejects.toThrow(
      'Saved Doubao speech credentials are invalid'
    )
  })

  it('keeps unreadable sealed credentials available to forget', async () => {
    await mkdirSync(join(homeState.dir, '.orca'), { recursive: true })
    writeFileSync(
      doubaoSpeechCredentialEnvelopeFile().path,
      'orca-doubao-speech:v1:encrypted:Zm9yZWlnbi1jaXBoZXJ0ZXh0'
    )

    expect(await hasDoubaoSpeechCredentials()).toBe(true)
    expect(await canReadDoubaoSpeechCredentials()).toBe(false)
  })

  it('clears the credential envelope', async () => {
    await saveDoubaoSpeechCredentials(apiKeyInput)
    await clearDoubaoSpeechCredentials()

    expect(await summarizeDoubaoSpeechCredentials()).toBeNull()
  })
})
