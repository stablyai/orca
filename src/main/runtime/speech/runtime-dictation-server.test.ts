import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore
} from '../../../shared/secure-storage/secret-store'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'

const homeState = vi.hoisted(() => ({ dir: '' }))

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof Os>()),
  homedir: () => homeState.dir
}))

import { getDictationServerStatus, setDictationServer } from './runtime-dictation-server'

const store = partialRuntimeStore({ getSettings: () => ({}) })
// Port 9 refuses the probe, which still saves.
const input = { baseUrl: 'http://127.0.0.1:9/v1', model: 'whisper-1' }

function writeProviderFile(text: string): string {
  const file = join(homeState.dir, '.orca', 'openai-compatible-speech-provider.enc')
  writeFileSync(file, text)
  return file
}

beforeEach(() => {
  homeState.dir = mkdtempSync(join(tmpdir(), 'orca-dictation-server-'))
  mkdirSync(join(homeState.dir, '.orca'))
  setSecretStore({
    isEncryptionAvailable: () => false,
    encryptString: () => {
      throw new Error('no secret store')
    },
    decryptString: () => {
      throw new Error('no secret store')
    },
    describeProtectionGap: () => null
  })
})

afterEach(() => {
  _resetSecretStoreForTests()
  rmSync(homeState.dir, { recursive: true, force: true })
})

it('keeps a provider another app sealed when this host has no secret store, but replaces a corrupt one', async () => {
  const sealed = 'orca-openai-compatible-speech:v1:encrypted:c2VhbGVk'
  const file = writeProviderFile(sealed)
  await expect(setDictationServer(store, input)).rejects.toThrow('saved by another Orca app')
  expect(readFileSync(file, 'utf8')).toBe(sealed)
  expect((await getDictationServerStatus(store)).unreadable).toBe('sealed-elsewhere')

  writeProviderFile('orca-openai-compatible-speech:v1:encrypted:not base64')
  expect((await getDictationServerStatus(store)).unreadable).toBe('unreadable')
  expect((await setDictationServer(store, input)).baseUrl).toBe('http://127.0.0.1:9/v1')
})
