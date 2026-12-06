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

import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { setMainHttpClient } from '../network/http-client'
import {
  addEndpointProfile,
  getEndpointProfilesState,
  removeEndpointProfile,
  testEndpointProfile
} from './endpoint-profile-commands'

const KEY = 'sk-sp-0123456789abcdef0123456789abcdef'

function addInput(overrides: Record<string, unknown> = {}) {
  return {
    label: 'Plan',
    protocol: 'openai',
    baseUrl: 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1/',
    apiKey: KEY,
    agents: ['qwen-code'],
    ...overrides
  }
}

describe('endpoint profiles', () => {
  beforeEach(() => {
    homeState.dir = mkdtempSync(join(tmpdir(), 'orca-endpoint-profiles-'))
    setAppEnvironment({
      getPath: () => homeState.dir,
      getAppPath: () => homeState.dir,
      getVersion: () => '0.0.0',
      isPackaged: () => true,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
      decryptString: (ciphertext) => ciphertext.toString('utf8').slice('sealed:'.length),
      describeProtectionGap: () => null
    })
  })

  afterEach(() => {
    setMainHttpClient(null)
    _resetSecretStoreForTests()
    rmSync(homeState.dir, { recursive: true, force: true })
  })

  it('seals the key and gives clients only a hint', async () => {
    const state = await addEndpointProfile(addInput())
    expect(state.protection).toBe('sealed')
    expect(state.profiles).toHaveLength(1)
    expect(state.profiles[0]).toMatchObject({
      label: 'Plan',
      baseUrl: 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1',
      keyHint: 'sk-…cdef'
    })
    expect(JSON.stringify(await getEndpointProfilesState())).not.toContain(KEY)
    const file = readFileSync(join(homeState.dir, '.orca', 'endpoint-profiles.enc'), 'utf8')
    expect(file).not.toContain(KEY)
    expect(file).not.toContain('qwencloudapi')
  })

  it('stores a repeated agent once', async () => {
    const state = await addEndpointProfile(addInput({ agents: ['qwen-code', 'qwen-code'] }))
    expect(state.profiles[0].agents).toEqual(['qwen-code'])
  })

  it('reports an invalid saved payload as unreadable and refuses to overwrite it', async () => {
    mkdirSync(join(homeState.dir, '.orca'), { recursive: true })
    const file = join(homeState.dir, '.orca', 'endpoint-profiles.enc')
    const envelope = `orca-endpoint-profiles:v1:plaintext:${Buffer.from('{').toString('base64')}`
    writeFileSync(file, envelope)
    expect(await getEndpointProfilesState()).toMatchObject({
      profiles: [],
      unreadable: 'unreadable'
    })
    await expect(addEndpointProfile(addInput())).rejects.toThrow()
    expect(readFileSync(file, 'utf8')).toBe(envelope)
  })

  it('refuses an insecure base URL and a key with line breaks', async () => {
    await expect(
      addEndpointProfile(addInput({ baseUrl: 'http://example.com/v1' }))
    ).rejects.toThrow(/https/)
    await expect(addEndpointProfile(addInput({ apiKey: 'sk-a\r\nX-Evil: 1' }))).rejects.toThrow()
    expect((await getEndpointProfilesState()).profiles).toEqual([])
  })

  it('removes a profile and deletes the file with the last one', async () => {
    const { profiles } = await addEndpointProfile(addInput())
    const state = await removeEndpointProfile({ id: profiles[0].id })
    expect(state.profiles).toEqual([])
    expect(await getEndpointProfilesState()).toMatchObject({ profiles: [], protection: null })
  })

  it('tests each protocol with its own auth header and keeps the model list', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = []
    setMainHttpClient({
      proxySession: () => null,
      fetch: (url, init) => {
        calls.push({ url, headers: Object.fromEntries(new Headers(init?.headers)) })
        return Promise.resolve(Response.json({ data: [{ id: 'm1' }, { id: 'm2' }] }))
      }
    })
    const openai = (await addEndpointProfile(addInput())).profiles[0]
    const anthropic = (
      await addEndpointProfile(
        addInput({
          protocol: 'anthropic',
          baseUrl: 'https://token-plan.maas.qwencloudapi.com/apps/anthropic',
          agents: ['claude']
        })
      )
    ).profiles[1]

    expect(await testEndpointProfile({ id: openai.id })).toEqual({ ok: true, models: ['m1', 'm2'] })
    expect(await testEndpointProfile({ id: anthropic.id })).toEqual({
      ok: true,
      models: ['m1', 'm2']
    })
    expect(calls[0].url).toBe('https://token-plan.maas.qwencloudapi.com/compatible-mode/v1/models')
    expect(calls[0].headers.authorization).toBe(`Bearer ${KEY}`)
    expect(calls[1].url).toBe('https://token-plan.maas.qwencloudapi.com/apps/anthropic/v1/models')
    expect(calls[1].headers['x-api-key']).toBe(KEY)
    expect(calls[1].headers['anthropic-version']).toBe('2023-06-01')
    expect((await getEndpointProfilesState()).profiles[0].models).toEqual(['m1', 'm2'])
  })

  it('reports failures without the key or the response body', async () => {
    let cancelled = false
    setMainHttpClient({
      proxySession: () => null,
      fetch: () =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode(`bad key ${KEY}`))
              },
              cancel() {
                cancelled = true
              }
            }),
            { status: 401 }
          )
        )
    })
    const { profiles } = await addEndpointProfile(addInput())
    const result = await testEndpointProfile({ id: profiles[0].id })
    expect(result).toEqual({ ok: false, error: 'The endpoint rejected the API key (HTTP 401)' })
    expect(cancelled).toBe(true)
  })
})
