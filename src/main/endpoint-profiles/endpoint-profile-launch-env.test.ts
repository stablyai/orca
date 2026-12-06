import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'

const homeState = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return { ...actual, homedir: () => homeState.dir }
})

import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { setMainHttpClient } from '../network/http-client'
import { agentModelCatalogInputStamp } from '../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import { applyEndpointProfileEnvironment } from '../ipc/pty/host-env/endpoint-profile-env'
import {
  addEndpointProfile,
  removeEndpointProfile,
  selectEndpointProfile,
  testEndpointProfile,
  updateEndpointProfile,
  type EndpointProfileSelectionStore
} from './endpoint-profile-commands'
import { endpointProfileLaunchEnv } from './endpoint-profile-launch-env'
import { runUnattendedLaunch } from './unattended-launch-scope'

const KEY = 'sk-sp-0123456789abcdef0123456789abcdef'
const BASE_URL = 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1'

let sealable = true
let userData: string
let selection: EndpointProfileSelectionStore
let settings: Pick<GlobalSettings, 'activeEndpointProfileIds'>

const ownDir = (): string => join(homeState.dir, '.qwen')
const managedDir = (id: string): string => join(userData, 'endpoint-profile-qwen-homes', id)
const readManaged = (id: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(managedDir(id), 'settings.json'), 'utf8'))

async function addProfile(overrides: Record<string, unknown> = {}): Promise<string> {
  const state = await addEndpointProfile({
    label: 'Plan',
    protocol: 'openai',
    baseUrl: BASE_URL,
    apiKey: KEY,
    agents: ['qwen-code'],
    ...overrides
  })
  const added = state.profiles.at(-1)
  if (!added) {
    throw new Error('profile not saved')
  }
  setMainHttpClient({
    proxySession: () => null,
    fetch: () =>
      Promise.resolve(Response.json({ data: [{ id: 'qwen3-coder-plus' }, { id: 'qwen3-max' }] }))
  })
  await testEndpointProfile({ id: added.id })
  return added.id
}

describe('endpoint profile launch env', () => {
  beforeEach(() => {
    homeState.dir = mkdtempSync(join(tmpdir(), 'orca-endpoint-launch-'))
    userData = mkdtempSync(join(tmpdir(), 'orca-endpoint-userdata-'))
    vi.stubEnv('QWEN_CONFIG_DIR', '')
    vi.stubEnv('QWEN_CLI_HOME', '')
    vi.stubEnv('QWEN_HOME', '')
    setAppEnvironment({
      getPath: () => userData,
      getAppPath: () => userData,
      getVersion: () => '0.0.0',
      isPackaged: () => true,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    sealable = true
    settings = {}
    selection = {
      getSettings: () => settings,
      updateSettings: (updates) => {
        settings = { activeEndpointProfileIds: updates.activeEndpointProfileIds }
      }
    }
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
      decryptString: (ciphertext) => {
        if (!sealable) {
          throw new Error('keychain locked')
        }
        return ciphertext.toString('utf8').slice('sealed:'.length)
      },
      describeProtectionGap: () => null
    })
  })

  afterEach(() => {
    setMainHttpClient(null)
    vi.unstubAllEnvs()
    _resetSecretStoreForTests()
    rmSync(homeState.dir, { recursive: true, force: true })
    rmSync(userData, { recursive: true, force: true })
  })

  it('writes the profile into a managed copy of the person’s Qwen settings', async () => {
    mkdirSync(join(ownDir(), 'memory'), { recursive: true })
    writeFileSync(
      join(ownDir(), 'settings.json'),
      `{
        // the person's own settings
        "theme": "dark",
        "providers": { "mine": { "protocol": "openai", "baseUrl": "https://mine.example/v1", "apiKey": "own-key", "models": [{ "model": "m" }] } },
        "model": { "name": "mine/m", "maxTokens": 7 },
        "security": { "auth": { "selectedType": "qwen-oauth", "other": 1 } },
        "permissions": { "trustDirectories": ["/own"] }
      }`
    )
    const id = await addProfile()
    await updateEndpointProfile({ id, defaultModel: 'qwen3-max' }, selection)
    await selectEndpointProfile({ agent: 'qwen-code', id }, selection)

    const { env } = await endpointProfileLaunchEnv('qwen-code', settings)
    expect(env).toEqual({ QWEN_CONFIG_DIR: managedDir(id) })
    expect(readManaged(id)).toEqual({
      theme: 'dark',
      providers: {
        mine: {
          protocol: 'openai',
          baseUrl: 'https://mine.example/v1',
          apiKey: 'own-key',
          models: [{ model: 'm' }]
        },
        'orca-endpoint-profile': {
          protocol: 'openai',
          baseUrl: BASE_URL,
          apiKey: KEY,
          models: [{ model: 'qwen3-coder-plus' }, { model: 'qwen3-max' }]
        }
      },
      model: { name: 'orca-endpoint-profile/qwen3-max', maxTokens: 7 },
      security: { auth: { selectedType: 'openai', other: 1 } },
      permissions: { trustDirectories: ['/own'] }
    })
    if (process.platform !== 'win32') {
      expect(lstatSync(join(managedDir(id), 'settings.json')).mode & 0o777).toBe(0o600)
      expect(lstatSync(managedDir(id)).mode & 0o777).toBe(0o700)
      expect(lstatSync(join(managedDir(id), 'memory')).isSymbolicLink()).toBe(true)
    }
    expect(readFileSync(join(ownDir(), 'settings.json'), 'utf8')).not.toContain(KEY)

    // Folders trusted in the managed copy survive the next launch's regeneration.
    const managed = readManaged(id)
    writeFileSync(
      join(managedDir(id), 'settings.json'),
      JSON.stringify({ ...managed, permissions: { trustDirectories: ['/own', '/repo'] } })
    )
    await endpointProfileLaunchEnv('qwen-code', settings)
    expect(readManaged(id).permissions).toEqual({ trustDirectories: ['/own', '/repo'] })

    const terminalEnv: Record<string, string> = {
      OPENAI_API_KEY: 'inherited',
      QWEN_CONFIG_DIR: '/x'
    }
    await applyEndpointProfileEnvironment(terminalEnv, { launchAgent: 'qwen-code', settings })
    expect(terminalEnv).toEqual({ OPENAI_API_KEY: 'inherited', QWEN_CONFIG_DIR: managedDir(id) })
  })

  it('falls back to the first tested model and ignores unreadable own settings', async () => {
    mkdirSync(ownDir(), { recursive: true })
    writeFileSync(join(ownDir(), 'settings.json'), '{ not json')
    const id = await addProfile()
    await selectEndpointProfile({ agent: 'qwen-code', id }, selection)
    await endpointProfileLaunchEnv('qwen-code', settings)
    expect(readManaged(id).model).toEqual({ name: 'orca-endpoint-profile/qwen3-coder-plus' })
  })

  it('launches without the profile, with a notice, once it is cleared, removed or unsealable', async () => {
    const id = await addProfile()
    await selectEndpointProfile({ agent: 'qwen-code', id }, selection)
    await endpointProfileLaunchEnv('qwen-code', settings)

    sealable = false
    // The store trusts its cache until the file changes.
    const later = new Date('2100-01-01T00:00:00Z')
    utimesSync(join(homeState.dir, '.orca', 'endpoint-profiles.enc'), later, later)
    const locked = await endpointProfileLaunchEnv('qwen-code', settings)
    expect(locked.env).toEqual({})
    expect(locked.notice).toBeTruthy()
    expect(JSON.stringify(locked)).not.toContain(KEY)
    sealable = true

    await selectEndpointProfile({ agent: 'qwen-code', id: null }, selection)
    expect(existsSync(join(managedDir(id), 'settings.json'))).toBe(false)
    expect(await endpointProfileLaunchEnv('qwen-code', settings)).toEqual({ env: {} })

    await selectEndpointProfile({ agent: 'qwen-code', id }, selection)
    await endpointProfileLaunchEnv('qwen-code', settings)
    const stale = { activeEndpointProfileIds: { 'qwen-code': id } }
    await removeEndpointProfile({ id }, selection)
    expect(settings.activeEndpointProfileIds).toEqual({})
    expect(existsSync(managedDir(id))).toBe(false)
    const removed = await endpointProfileLaunchEnv('qwen-code', stale)
    expect(removed.env).toEqual({})
    expect(removed.notice).toBeTruthy()
  })

  it('removing a profile never reaches into the person’s own folders', async () => {
    mkdirSync(join(ownDir(), 'skills'), { recursive: true })
    writeFileSync(join(ownDir(), 'skills', 'mine.md'), 'keep')
    const id = await addProfile()
    await selectEndpointProfile({ agent: 'qwen-code', id }, selection)
    await endpointProfileLaunchEnv('qwen-code', settings)
    await removeEndpointProfile({ id }, selection)
    expect(readFileSync(join(ownDir(), 'skills', 'mine.md'), 'utf8')).toBe('keep')
  })

  it('selects only a profile that lists the agent and speaks its protocol', async () => {
    const claudeOnly = await addProfile({ agents: ['claude'] })
    await expect(
      selectEndpointProfile({ agent: 'qwen-code', id: claudeOnly }, selection)
    ).rejects.toThrow(/not allowed/)

    const anthropic = await addProfile({
      protocol: 'anthropic',
      baseUrl: 'https://token-plan.maas.qwencloudapi.com/apps/anthropic'
    })
    await selectEndpointProfile({ agent: 'qwen-code', id: anthropic }, selection)
    expect((await endpointProfileLaunchEnv('qwen-code', settings)).env).toEqual({})
  })

  it('skips automations and bots unless the profile allows them', async () => {
    const id = await addProfile()
    await selectEndpointProfile({ agent: 'qwen-code', id }, selection)
    expect(
      await runUnattendedLaunch(() => endpointProfileLaunchEnv('qwen-code', settings))
    ).toEqual({ env: {} })
    expect(await endpointProfileLaunchEnv('qwen-code', settings, { unattended: true })).toEqual({
      env: {}
    })

    await updateEndpointProfile({ id, allowAutomations: true }, selection)
    const allowed = await runUnattendedLaunch(() => endpointProfileLaunchEnv('qwen-code', settings))
    expect(allowed.env.QWEN_CONFIG_DIR).toBe(managedDir(id))
  })

  it('changes the model catalog stamp when the profile or its default model changes', async () => {
    const first = await addProfile()
    const second = await addProfile({ label: 'Other' })
    const stampFor = async (id: string): Promise<string> => {
      await selectEndpointProfile({ agent: 'qwen-code', id }, selection)
      const { env } = await endpointProfileLaunchEnv('qwen-code', settings)
      return agentModelCatalogInputStamp({
        command: 'qwen',
        cwd: homeState.dir,
        env: { PATH: '', ...env },
        configFiles: [join(env.QWEN_CONFIG_DIR, 'settings.json')]
      })
    }
    const before = await stampFor(first)
    expect(await stampFor(second)).not.toBe(before)
    expect(await stampFor(first)).toBe(before)
    await updateEndpointProfile({ id: first, defaultModel: 'qwen3-max' }, selection)
    expect(await stampFor(first)).not.toBe(before)
  })
})
