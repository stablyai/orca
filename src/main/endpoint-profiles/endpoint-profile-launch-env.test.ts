import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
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
import { chatEndpointProfileEnv, endpointProfileLaunchEnv } from './endpoint-profile-launch-env'
import { resetEndpointProfileSessionBindingsForTests } from './endpoint-profile-session-binding'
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
    resetEndpointProfileSessionBindingsForTests()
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
    expect(env).toEqual({ QWEN_CONFIG_DIR: managedDir(id), QWEN_HOME: managedDir(id) })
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
    expect(terminalEnv).toEqual({
      OPENAI_API_KEY: 'inherited',
      QWEN_CONFIG_DIR: managedDir(id),
      QWEN_HOME: managedDir(id)
    })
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
    const claudeOnly = await addProfile({
      protocol: 'anthropic',
      baseUrl: 'https://token-plan.maas.qwencloudapi.com/apps/anthropic',
      agents: ['claude']
    })
    await expect(
      selectEndpointProfile({ agent: 'qwen-code', id: claudeOnly }, selection)
    ).rejects.toThrow(/not allowed/)

    await expect(
      addProfile({
        protocol: 'anthropic',
        baseUrl: 'https://token-plan.maas.qwencloudapi.com/apps/anthropic'
      })
    ).rejects.toThrow(/cannot be used with qwen-code/)
    const anthropicClaude = await addProfile({
      protocol: 'anthropic',
      baseUrl: 'https://token-plan.maas.qwencloudapi.com/apps/anthropic',
      agents: ['claude']
    })
    await expect(
      updateEndpointProfile({ id: anthropicClaude, agents: ['qwen-code'] }, selection)
    ).rejects.toThrow(/cannot be used with qwen-code/)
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
  it('never lets a profile id leave the managed homes root', async () => {
    mkdirSync(join(userData, 'keep'), { recursive: true })
    await expect(removeEndpointProfile({ id: '..' }, selection)).rejects.toThrow()
    await expect(
      selectEndpointProfile({ agent: 'qwen-code', id: '../keep' }, selection)
    ).rejects.toThrow()
    await expect(updateEndpointProfile({ id: '..' }, selection)).rejects.toThrow()
    expect(existsSync(join(userData, 'keep'))).toBe(true)
    const { clearQwenEndpointProfileHome } = await import('./endpoint-profile-qwen-home')
    await expect(clearQwenEndpointProfileHome('..', { profileGone: true })).rejects.toThrow()
    expect(existsSync(userData)).toBe(true)
  })

  it('keeps a chat on the profile it started with after the selection changes', async () => {
    const first = await addProfile()
    const second = await addProfile({ label: 'Other' })
    await selectEndpointProfile({ agent: 'qwen-code', id: first }, selection)
    const started = await chatEndpointProfileEnv('qwen-code', settings, {
      bot: false,
      sessionId: 'chat-1'
    })
    expect(started.QWEN_CONFIG_DIR).toBe(managedDir(first))
    await selectEndpointProfile({ agent: 'qwen-code', id: second }, selection)
    const resumed = await chatEndpointProfileEnv('qwen-code', settings, {
      bot: false,
      sessionId: 'chat-1'
    })
    expect(resumed.QWEN_CONFIG_DIR).toBe(managedDir(first))
    const fresh = await chatEndpointProfileEnv('qwen-code', settings, {
      bot: false,
      sessionId: 'chat-2'
    })
    expect(fresh.QWEN_CONFIG_DIR).toBe(managedDir(second))
  })

  it('keeps the automation gate for later launches of an automation chat', async () => {
    const id = await addProfile()
    await selectEndpointProfile({ agent: 'qwen-code', id }, selection)
    const first = await runUnattendedLaunch(() =>
      chatEndpointProfileEnv('qwen-code', settings, { bot: false, sessionId: 'auto-1' })
    )
    expect(first).toEqual({})
    const later = await chatEndpointProfileEnv('qwen-code', settings, {
      bot: false,
      sessionId: 'auto-1'
    })
    expect(later).toEqual({})
  })

  it('clears a default model that a refreshed model list no longer holds', async () => {
    const id = await addProfile()
    await updateEndpointProfile({ id, defaultModel: 'qwen3-max' }, selection)
    setMainHttpClient({
      proxySession: () => null,
      fetch: () => Promise.resolve(Response.json({ data: [{ id: 'other-model' }] }))
    })
    await testEndpointProfile({ id })
    const state = await updateEndpointProfile({ id, label: 'Renamed' }, selection)
    expect(state.profiles.find((profile) => profile.id === id)).toMatchObject({
      label: 'Renamed',
      models: ['other-model']
    })
    expect(state.profiles[0].defaultModel).toBeUndefined()
  })
  it('never moves a chat that already has a session onto a profile', async () => {
    const id = await addProfile()
    await selectEndpointProfile({ agent: 'qwen-code', id }, selection)
    const existing = await chatEndpointProfileEnv('qwen-code', settings, {
      bot: false,
      sessionId: 'old-chat',
      hasSession: true
    })
    expect(existing).toEqual({})
    const again = await chatEndpointProfileEnv('qwen-code', settings, {
      bot: false,
      sessionId: 'old-chat'
    })
    expect(again).toEqual({})
  })

  it('does not replace saved bindings after a failed read, and launches without a profile', async () => {
    const id = await addProfile()
    await selectEndpointProfile({ agent: 'qwen-code', id }, selection)
    const file = join(userData, 'endpoint-profile-session-bindings.json')
    writeFileSync(file, '{ not json')
    const warnings: string[] = []
    const unreadable = await chatEndpointProfileEnv('qwen-code', settings, {
      bot: false,
      sessionId: 'chat-a',
      logger: { warn: (message) => warnings.push(message) }
    })
    expect(unreadable).toEqual({})
    expect(warnings).toHaveLength(1)
    expect(readFileSync(file, 'utf8')).toBe('{ not json')

    writeFileSync(file, JSON.stringify({ 'chat-a': { profileId: null, unattended: false } }))
    const recovered = await chatEndpointProfileEnv('qwen-code', settings, {
      bot: false,
      sessionId: 'chat-a'
    })
    expect(recovered).toEqual({})
    const fresh = await chatEndpointProfileEnv('qwen-code', settings, {
      bot: false,
      sessionId: 'chat-b'
    })
    expect(fresh.QWEN_CONFIG_DIR).toBe(managedDir(id))
    expect(JSON.parse(readFileSync(file, 'utf8'))['chat-a']).toEqual({
      profileId: null,
      unattended: false
    })
  })

  it('keeps a chat off the profile when its binding cannot be saved, and saves it later', async () => {
    const id = await addProfile()
    await selectEndpointProfile({ agent: 'qwen-code', id }, selection)
    const file = join(userData, 'endpoint-profile-session-bindings.json')
    chmodSync(userData, 0o500)
    let failed: Record<string, string>
    try {
      failed = await chatEndpointProfileEnv('qwen-code', settings, {
        bot: false,
        sessionId: 'chat-a'
      })
    } finally {
      chmodSync(userData, 0o700)
    }
    expect(failed).toEqual({})
    expect(existsSync(file)).toBe(false)

    const later = await chatEndpointProfileEnv('qwen-code', settings, {
      bot: false,
      sessionId: 'chat-b'
    })
    expect(later.QWEN_CONFIG_DIR).toBe(managedDir(id))
    expect(JSON.parse(readFileSync(file, 'utf8'))['chat-a']).toEqual({
      profileId: null,
      unattended: false
    })
  })

  it('relinks shared folders when the config folder they come from changes', async () => {
    const first = join(homeState.dir, 'first')
    const second = join(homeState.dir, 'second')
    for (const dir of [first, second]) {
      mkdirSync(join(dir, 'skills'), { recursive: true })
    }
    const id = await addProfile()
    await selectEndpointProfile({ agent: 'qwen-code', id }, selection)
    await endpointProfileLaunchEnv('qwen-code', settings, { env: { QWEN_CONFIG_DIR: first } })
    expect(realpathSync(join(managedDir(id), 'skills'))).toBe(realpathSync(join(first, 'skills')))
    await endpointProfileLaunchEnv('qwen-code', settings, { env: { QWEN_CONFIG_DIR: second } })
    expect(realpathSync(join(managedDir(id), 'skills'))).toBe(realpathSync(join(second, 'skills')))
  })
})
