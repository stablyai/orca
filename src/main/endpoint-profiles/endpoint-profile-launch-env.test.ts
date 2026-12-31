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
import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'

const homeState = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return { ...actual, homedir: () => homeState.dir }
})

import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { setMainHttpClient } from '../network/http-client'
import { agentModelCatalogInputStamp } from '../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import { applyEndpointProfileEnvironment } from '../pty/host-env/endpoint-profile-env'
import {
  addEndpointProfile,
  removeEndpointProfile,
  selectEndpointProfile,
  testEndpointProfile,
  updateEndpointProfile,
  type EndpointProfileSelectionStore
} from './endpoint-profile-commands'
import {
  chatEndpointProfileEnv,
  chatHoldsProfileClosedToAutomations,
  endpointProfileLaunchEnv,
  terminalHoldsProfileClosedToAutomations
} from './endpoint-profile-launch-env'
import {
  recordEndpointProfileTerminalLaunch,
  resetEndpointProfileSessionBindingsForTests
} from './endpoint-profile-session-binding'
import { runUnattendedLaunch } from './unattended-launch-scope'
import { buildPiRpcLaunch } from '../pi/rpc/launch/rpc-launch'
import { piEndpointProfileLaunch } from '../pi/rpc/launch/pi-endpoint-profile'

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

  describe('Claude Code', () => {
    const ANTHROPIC_URL = 'http://127.0.0.1:4000/anthropic'
    const addClaude = (overrides: Record<string, unknown> = {}): Promise<string> =>
      addProfile({
        protocol: 'anthropic',
        baseUrl: ANTHROPIC_URL,
        agents: ['claude'],
        ...overrides
      })

    it('sets the endpoint, token and models, and neutralises inherited credentials', async () => {
      const id = await addClaude()
      await updateEndpointProfile(
        { id, allowAutomations: false, defaultModel: 'qwen3-max' },
        selection
      )
      await selectEndpointProfile({ agent: 'claude', id }, selection)
      const { env } = await endpointProfileLaunchEnv('claude', settings)
      expect(env).toEqual({
        ANTHROPIC_BASE_URL: ANTHROPIC_URL,
        ANTHROPIC_AUTH_TOKEN: KEY,
        ANTHROPIC_API_KEY: '',
        CLAUDE_CODE_OAUTH_TOKEN: '',
        CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
        API_TIMEOUT_MS: '600000',
        ANTHROPIC_MODEL: 'qwen3-max',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'qwen3-max',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'qwen3-max',
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'qwen3-max'
      })

      const terminal: Record<string, string> = {
        ANTHROPIC_API_KEY: 'sk-inherited',
        CLAUDE_CODE_OAUTH_TOKEN: 'oauth-inherited',
        PATH: '/bin'
      }
      await applyEndpointProfileEnvironment(terminal, { launchAgent: 'claude', settings })
      expect(terminal.ANTHROPIC_API_KEY).toBe('')
      expect(terminal.CLAUDE_CODE_OAUTH_TOKEN).toBe('')
      expect(terminal.ANTHROPIC_AUTH_TOKEN).toBe(KEY)
      expect(terminal.PATH).toBe('/bin')

      const other: Record<string, string> = { ANTHROPIC_API_KEY: 'sk-inherited' }
      await applyEndpointProfileEnvironment(other, { launchAgent: 'codex', settings })
      expect(other).toEqual({ ANTHROPIC_API_KEY: 'sk-inherited' })
    })

    it('sends no model variables until a default model is chosen', async () => {
      const id = await addClaude()
      await selectEndpointProfile({ agent: 'claude', id }, selection)
      const { env, profile } = await endpointProfileLaunchEnv('claude', settings)
      expect(Object.keys(env).some((key) => key.includes('MODEL'))).toBe(false)
      expect(profile).toEqual({ id, models: ['qwen3-coder-plus', 'qwen3-max'] })
    })

    it('launches without the profile once it is cleared, removed, unsealable or not Anthropic', async () => {
      const id = await addClaude()
      await selectEndpointProfile({ agent: 'claude', id }, selection)
      const stale = { activeEndpointProfileIds: { claude: id } }

      sealable = false
      const later = new Date('2100-01-01T00:00:00Z')
      utimesSync(join(homeState.dir, '.orca', 'endpoint-profiles.enc'), later, later)
      const locked = await endpointProfileLaunchEnv('claude', settings)
      expect(locked.env).toEqual({})
      expect(locked.notice).toBeTruthy()
      expect(JSON.stringify(locked)).not.toContain(KEY)
      sealable = true

      await selectEndpointProfile({ agent: 'claude', id: null }, selection)
      expect(await endpointProfileLaunchEnv('claude', settings)).toEqual({ env: {} })

      const openai = await addProfile()
      const wrong = await endpointProfileLaunchEnv('claude', {
        activeEndpointProfileIds: { claude: openai }
      })
      expect(wrong.env).toEqual({})
      expect(wrong.notice).toBeTruthy()

      await removeEndpointProfile({ id }, selection)
      const removed = await endpointProfileLaunchEnv('claude', stale)
      expect(removed.env).toEqual({})
      expect(removed.notice).toBeTruthy()
    })

    it('skips automations and bots unless the profile allows them', async () => {
      const id = await addClaude()
      await selectEndpointProfile({ agent: 'claude', id }, selection)
      expect(await endpointProfileLaunchEnv('claude', settings, { unattended: true })).toEqual({
        env: {}
      })
      expect(await runUnattendedLaunch(() => endpointProfileLaunchEnv('claude', settings))).toEqual(
        { env: {} }
      )
      await updateEndpointProfile({ id, allowAutomations: true }, selection)
      const allowed = await runUnattendedLaunch(() => endpointProfileLaunchEnv('claude', settings))
      expect(allowed.env.ANTHROPIC_AUTH_TOKEN).toBe(KEY)

      // A later keyless launch may only reattach the kept agent, which still holds the key.
      const automation = () =>
        runUnattendedLaunch(() =>
          chatEndpointProfileEnv('claude', settings, { bot: false, sessionId: 'auto-chat' })
        )
      expect((await automation()).ANTHROPIC_AUTH_TOKEN).toBe(KEY)
      await updateEndpointProfile({ id, allowAutomations: false }, selection)
      expect(await automation()).toEqual({})
      expect(await chatHoldsProfileClosedToAutomations('auto-chat')).toBe(true)
    })

    it('keeps a chat on the profile and automation flag of its first launch', async () => {
      const id = await addClaude()
      await selectEndpointProfile({ agent: 'claude', id }, selection)
      const first = await chatEndpointProfileEnv('claude', settings, {
        bot: false,
        sessionId: 'claude-chat-1'
      })
      expect(first.ANTHROPIC_AUTH_TOKEN).toBe(KEY)
      await selectEndpointProfile({ agent: 'claude', id: null }, selection)
      const resumed = await chatEndpointProfileEnv('claude', settings, {
        bot: false,
        sessionId: 'claude-chat-1'
      })
      expect(resumed.ANTHROPIC_AUTH_TOKEN).toBe(KEY)
      const bot = await chatEndpointProfileEnv(
        'claude',
        { activeEndpointProfileIds: { claude: id } },
        {
          bot: true,
          sessionId: 'claude-bot-1'
        }
      )
      expect(bot).toEqual({})
    })

    it('marks a terminal holding the key once its profile closes to automations', async () => {
      const id = await addClaude()
      await selectEndpointProfile({ agent: 'claude', id }, selection)
      await applyEndpointProfileEnvironment({}, { launchAgent: 'claude', settings, ptyId: 'pty-1' })
      await applyEndpointProfileEnvironment({}, { launchAgent: 'codex', settings, ptyId: 'pty-2' })
      await updateEndpointProfile({ id, allowAutomations: true }, selection)
      expect(await terminalHoldsProfileClosedToAutomations('pty-1')).toBe(false)

      await updateEndpointProfile({ id, allowAutomations: false }, selection)
      expect(await terminalHoldsProfileClosedToAutomations('pty-1')).toBe(true)
      expect(await terminalHoldsProfileClosedToAutomations('pty-2')).toBe(false)

      // A later spawn of the same terminal may only reattach the live process, which kept the key.
      await selectEndpointProfile({ agent: 'claude', id: null }, selection)
      await applyEndpointProfileEnvironment({}, { launchAgent: 'claude', settings, ptyId: 'pty-1' })
      expect(await terminalHoldsProfileClosedToAutomations('pty-1')).toBe(true)
      await selectEndpointProfile({ agent: 'claude', id }, selection)

      // Two spawns of one terminal at once: when the first one's save fails, neither gets the key.
      const other = await addClaude()
      const bindingsFile = join(userData, 'endpoint-profile-session-bindings.json')
      rmSync(bindingsFile)
      mkdirSync(bindingsFile)
      const spawned: Record<string, string>[] = [{}, {}]
      await Promise.all(
        spawned.map((env) =>
          applyEndpointProfileEnvironment(env, { launchAgent: 'claude', settings, ptyId: 'pty-4' })
        )
      )
      expect(spawned.map((env) => env.ANTHROPIC_AUTH_TOKEN)).toEqual([undefined, undefined])
      // Likewise for two launches of one chat whose key mark cannot be saved; a later one tries again.
      const chatLaunch = () =>
        chatEndpointProfileEnv('claude', settings, { bot: false, sessionId: 'claude-chat-2' })
      const chats = await Promise.all([chatLaunch(), chatLaunch()])
      expect(chats.map((env) => env.ANTHROPIC_AUTH_TOKEN)).toEqual([undefined, undefined])
      rmSync(bindingsFile, { recursive: true })
      expect((await chatLaunch()).ANTHROPIC_AUTH_TOKEN).toBe(KEY)
      const saved = () => JSON.parse(readFileSync(bindingsFile, 'utf8'))
      expect(saved()['claude-chat-2']).toMatchObject({ profileId: id, keyed: true })
      // Spawns of one terminal on two profiles whose saves both fail: a retry of the first saves again.
      rmSync(bindingsFile)
      mkdirSync(bindingsFile)
      const failed = await Promise.allSettled([
        recordEndpointProfileTerminalLaunch('pty-5', id),
        recordEndpointProfileTerminalLaunch('pty-5', other)
      ])
      expect(failed.map((result) => result.status)).toEqual(['rejected', 'rejected'])
      rmSync(bindingsFile, { recursive: true })
      const retried: Record<string, string> = {}
      await applyEndpointProfileEnvironment(retried, {
        launchAgent: 'claude',
        settings,
        ptyId: 'pty-5'
      })
      expect(retried.ANTHROPIC_AUTH_TOKEN).toBe(KEY)
      expect(saved()['terminal:pty-5']).toMatchObject({ profileId: id, keyed: true })

      // After a restart an unreadable store is not an empty one: no terminal reads as safe, a new
      // launch gets no key, and nothing writes over the saved bindings.
      writeFileSync(bindingsFile, '{not json')
      resetEndpointProfileSessionBindingsForTests()
      expect(await terminalHoldsProfileClosedToAutomations('pty-2')).toBe(true)
      const env: Record<string, string> = {}
      await applyEndpointProfileEnvironment(env, {
        launchAgent: 'claude',
        settings,
        ptyId: 'pty-3'
      })
      expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
      expect(readFileSync(bindingsFile, 'utf8')).toBe('{not json')
    })
  })

  it('gives a Pi chat the key only in its environment, never its arguments or a terminal', async () => {
    const id = await addProfile({ agents: ['pi'] })
    await selectEndpointProfile({ agent: 'pi', id }, selection)
    const { env, profile } = await endpointProfileLaunchEnv('pi', settings)
    expect(env).toEqual({
      ORCA_ENDPOINT_PROFILE_NAME: 'Plan',
      ORCA_ENDPOINT_PROFILE_BASE_URL: BASE_URL,
      ORCA_ENDPOINT_PROFILE_API_KEY: KEY,
      ORCA_ENDPOINT_PROFILE_MODELS: '["qwen3-coder-plus","qwen3-max"]',
      ORCA_ENDPOINT_PROFILE_MODEL: 'qwen3-coder-plus'
    })
    expect(JSON.stringify(profile)).not.toContain(KEY)
    const endpointProfile = await piEndpointProfileLaunch(env, userData)
    const launch = buildPiRpcLaunch({
      command: 'pi',
      cwd: userData,
      fullAccess: true,
      env,
      ...(endpointProfile ? { endpointProfile } : {})
    })
    expect(launch.args.slice(-4)).toEqual([
      '--provider',
      'orca-endpoint-profile',
      '--model',
      'qwen3-coder-plus'
    ])
    expect(launch.args.join(' ')).not.toContain(KEY)
    expect(readFileSync(join(userData, 'orca-endpoint-profile.ts'), 'utf8')).not.toContain(KEY)

    const terminal: Record<string, string> = { PATH: '/bin' }
    await applyEndpointProfileEnvironment(terminal, { launchAgent: 'pi', settings })
    expect(terminal).toEqual({ PATH: '/bin' })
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
})
