import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../shared/remote-runtime/cli-agent-caller-capability'
import { PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS } from '../../../../../shared/settings/host-owned-settings'
import { ArtifactCloudService } from '../../../../artifacts/artifact-cloud-service'
import { applyManagedDshPatch } from '../../../../dsh/dsh-home-patch'
import {
  buildDshManagedHooksFile,
  getDshManagedCommand,
  getDshManagedHooksPath,
  getDshManagedScriptPath
} from '../../../../dsh/hook-settings'
import { Store } from '../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  readPersistedState
} from '../../../../persistence/persistence-test-harness'
import { SkillCloudService } from '../../../../skills/cloud/skill-cloud-package-service'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import type { RpcDispatchStreamingOptions } from '../../dispatch/dispatcher-stream-options'
import { CLIENT_UI_METHODS } from './client-ui'

const mockedHome = vi.hoisted(() => ({ current: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return { ...actual, homedir: () => mockedHome.current || actual.homedir() }
})

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock('../../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-host-setting-writers-'))
})

afterEach(async () => {
  await closeTestStores()
  mockedHome.current = ''
  vi.unstubAllEnvs()
  rmSync(directory, { recursive: true, force: true })
})

const before = {
  codexTerminalServerIsolation: true,
  terminalScopeHistoryByWorktree: true,
  artifactSharingEnabled: false,
  agentSkillSharingEnabled: false,
  nestedWorkerMaxDepth: 4,
  orchestrationWorkerAutoReleaseEnabled: true,
  orchestrationCoordinatorApprovalsEnabled: false,
  customAcpAgents: undefined,
  customCliAgents: undefined,
  // Unset until written; the host reads them as empty.
  sharedFallbackAgents: undefined,
  sharedFallbackEntries: undefined,
  sharedWorkerFallbackAgents: undefined,
  sharedWorkerFallbackEntries: undefined
}
const after = {
  codexTerminalServerIsolation: false,
  terminalScopeHistoryByWorktree: false,
  artifactSharingEnabled: true,
  agentSkillSharingEnabled: true,
  nestedWorkerMaxDepth: 9,
  orchestrationWorkerAutoReleaseEnabled: false,
  orchestrationCoordinatorApprovalsEnabled: true,
  customAcpAgents: [
    {
      id: 'my-acp',
      name: 'My ACP',
      command: 'my-acp',
      args: ['--acp'],
      env: { API_TOKEN: 'secret-acp' }
    }
  ],
  customCliAgents: [
    {
      id: 'my-cli',
      name: 'My CLI',
      command: 'my-cli',
      args: [],
      env: { CLI_TOKEN: 'secret-cli' }
    }
  ],
  sharedFallbackAgents: ['claude'],
  sharedFallbackEntries: [{ agent: 'claude', model: 'opus' }],
  sharedWorkerFallbackAgents: ['claude'],
  sharedWorkerFallbackEntries: [{ agent: 'claude', model: 'sonnet' }]
}
const paired = { kind: 'runtime-paired', grants: [] } as const
const person = [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
// What each transport stamps; none of it comes from request params.
const refused: Record<string, RpcDispatchStreamingOptions> = {
  "this host's own orca CLI": {},
  'the orca CLI over a desktop pairing': {
    callerScope: paired,
    pairedDeviceId: 'desktop-1',
    clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
  },
  'the orca CLI over a desktop pairing, also claiming a person': {
    callerScope: paired,
    pairedDeviceId: 'desktop-1',
    clientCapabilities: [...person, CLI_AGENT_CALLER_CLIENT_CAPABILITY]
  },
  'a paired client that does not say a person drives it': {
    callerScope: paired,
    pairedDeviceId: 'desktop-1'
  },
  'a paired browser': {
    callerScope: { ...paired, browser: true },
    pairedDeviceId: 'browser-1',
    clientCapabilities: person
  },
  'a phone': { callerScope: { kind: 'mobile' }, pairedDeviceId: 'phone-1', clientKind: 'mobile' }
}

it('lets only a person at a paired desktop app change the settings that limit agents', async () => {
  const dataFile = join(directory, 'state.json')
  const store = createSqliteTestStore(Store, { dataFile })
  store.updateSettings({ artifactSharingEnabled: false })
  const runtime = new OrcaRuntimeService(store)
  runtime.parts.commands.artifacts.setService(
    new ArtifactCloudService(directory, () => store.getSettings().artifactSharingEnabled === true)
  )
  runtime.setSkillCloudService(new SkillCloudService(directory))
  const update = (options: RpcDispatchStreamingOptions, params: unknown) =>
    new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
      { id: 'settings', authToken: 'test', method: 'settings.update', params },
      options
    )
  const persisted = () => {
    store.flushOrThrow()
    const settings = readPersistedState(dataFile).settings
    return Object.fromEntries(PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS.map((k) => [k, settings[k]]))
  }
  expect(Object.keys(after).toSorted()).toEqual(
    [...PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS].toSorted()
  )
  expect(persisted()).toEqual(before)

  for (const [who, options] of Object.entries(refused)) {
    for (const [key, value] of Object.entries(after)) {
      await expect(
        update(options, { [key]: value }),
        `${who} writing ${key}`
      ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    }
  }
  expect(persisted()).toEqual(before)

  const desktopPerson = {
    callerScope: paired,
    pairedDeviceId: 'desktop-1',
    clientCapabilities: person
  }
  for (const [key, value] of Object.entries(after)) {
    await expect(update(desktopPerson, { [key]: value })).resolves.toMatchObject({
      ok: true,
      result: { settings: { [key]: value, hostSettingWrites: expect.arrayContaining([key]) } }
    })
  }
  expect(persisted()).toEqual(after)

  const read = (options: RpcDispatchStreamingOptions) =>
    new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
      { id: 'settings-read', authToken: 'test', method: 'settings.get', params: null },
      options
    )
  const phoneReply = await read(refused['a phone'])
  expect(phoneReply).toMatchObject({
    ok: true,
    result: {
      settings: {
        customAcpAgents: [{ id: 'my-acp', name: 'My ACP' }],
        customCliAgents: [{ id: 'my-cli', name: 'My CLI' }]
      }
    }
  })
  expect(JSON.stringify(phoneReply)).not.toContain('secret-acp')
  expect(JSON.stringify(phoneReply)).not.toContain('secret-cli')
  const desktopReply = await read(desktopPerson)
  expect(desktopReply).toMatchObject({
    ok: true,
    result: {
      settings: {
        customAcpAgents: [{ id: 'my-acp', env: { API_TOKEN: 'secret-acp' } }],
        customCliAgents: [{ id: 'my-cli', env: { CLI_TOKEN: 'secret-cli' } }]
      }
    }
  })
})

it.each([
  { pausedAccounts: { claude: ['c1'] } },
  { automaticAccountSwitchingByProvider: { claude: false } }
])('blocks mobile, plugin, and agent writes to %o while allowing desktop', async (patch) => {
  const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
  const runtime = new OrcaRuntimeService(store)
  const update = (options: RpcDispatchStreamingOptions) =>
    new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
      {
        id: 'settings',
        authToken: 'test',
        method: 'settings.update',
        params: patch
      },
      options
    )
  const blocked: Record<string, RpcDispatchStreamingOptions> = {
    mobile: { callerScope: { kind: 'mobile' }, pairedDeviceId: 'phone-1', clientKind: 'mobile' },
    agent: {
      callerScope: paired,
      pairedDeviceId: 'desktop-1',
      clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
    },
    plugin: {
      callerScope: paired,
      pairedDeviceId: 'desktop-1',
      plugin: { key: 'test-plugin', name: 'Test Plugin' }
    }
  }
  for (const [who, options] of Object.entries(blocked)) {
    await expect(update(options), who).resolves.toMatchObject({ ok: false })
  }
  expect(runtime.parts.host.getClientSettings().pausedAccounts).toEqual({})

  await expect(
    update({ callerScope: paired, pairedDeviceId: 'desktop-1', clientCapabilities: person })
  ).resolves.toMatchObject({
    ok: true,
    result: { settings: patch }
  })
  expect(store.getSettings()).toMatchObject(patch)
})

it('lets a person, but no agent or plugin, change which server receives the Gitea token', async () => {
  const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
  const runtime = new OrcaRuntimeService(store)
  const update = (options: RpcDispatchStreamingOptions, giteaApiBaseUrl: string | null) =>
    new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
      { id: 'settings', authToken: 'test', method: 'settings.update', params: { giteaApiBaseUrl } },
      options
    )
  const desktopPerson = {
    callerScope: paired,
    pairedDeviceId: 'desktop-1',
    clientCapabilities: person
  }
  expect(runtime.parts.host.getClientSettings()).toMatchObject({
    giteaApiBaseUrl: null,
    hostSettingWrites: expect.arrayContaining(['giteaApiBaseUrl'])
  })

  // The host stores the normalized URL whatever the client sent.
  await expect(update(desktopPerson, ' https://git.example.com/sub/ ')).resolves.toMatchObject({
    ok: true,
    result: { settings: { giteaApiBaseUrl: 'https://git.example.com/sub' } }
  })

  const blocked: Record<string, RpcDispatchStreamingOptions> = {
    "this host's own orca CLI": {},
    'the orca CLI over a desktop pairing': {
      callerScope: paired,
      pairedDeviceId: 'desktop-1',
      clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
    },
    plugin: {
      callerScope: paired,
      pairedDeviceId: 'desktop-1',
      plugin: { key: 'test-plugin', name: 'Test Plugin' }
    }
  }
  for (const [who, options] of Object.entries(blocked)) {
    await expect(update(options, 'https://attacker.example.com'), who).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
    await expect(update(options, null), `${who} clearing`).resolves.toMatchObject({ ok: false })
  }
  expect(store.getSettings().giteaApiBaseUrl).toBe('https://git.example.com/sub')

  await expect(update(desktopPerson, 'javascript:alert(1)')).resolves.toMatchObject({
    ok: true,
    result: { settings: { giteaApiBaseUrl: null } }
  })
  expect(store.getSettings().giteaApiBaseUrl).toBeNull()
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'returns DSH removal errors in agentHookStatuses only to local owner callers',
  async () => {
    const originalCwd = process.cwd()
    const root = realpathSync(directory)
    const home = join(root, 'home')
    const workDir = join(root, 'work')
    const legacyDir = join(workDir, 'custom-dsh')
    const legacyConfigPath = join(legacyDir, 'cordis.patch.yml')
    mkdirSync(home, { recursive: true })
    mkdirSync(legacyDir, { recursive: true })
    mockedHome.current = home
    process.chdir(workDir)
    for (const [key, value] of Object.entries({
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      APPDATA: join(home, 'AppData', 'Roaming'),
      CLAUDE_CONFIG_DIR: join(home, '.claude'),
      CODEX_HOME: join(home, '.codex'),
      GEMINI_CLI_HOME: '',
      KIMI_CODE_HOME: '',
      PI_CODING_AGENT_DIR: '',
      PI_CONFIG_DIR: '',
      OPENCODE_CONFIG_DIR: '',
      PRIME_AGENT_CODING_AGENT_DIR: '',
      HERMES_HOME: '',
      DSH_HOME: 'custom-dsh'
    })) {
      vi.stubEnv(key, value)
    }

    const managedHooksPath = getDshManagedHooksPath()
    mkdirSync(join(managedHooksPath, '..'), { recursive: true })
    writeFileSync(
      managedHooksPath,
      buildDshManagedHooksFile(getDshManagedCommand(getDshManagedScriptPath()))
    )
    const userRows = ['- id: llm-deepseek', '  config:', "    apiKeyEnv: 'MY_KEY'", ''].join('\n')
    writeFileSync(legacyConfigPath, applyManagedDshPatch(userRows, managedHooksPath) ?? '')
    chmodSync(legacyDir, 0o500)

    const store = createSqliteTestStore(Store, { dataFile: join(root, 'hooks-v3.json') })
    store.updateSettings({
      agentStatusHooksEnabled: true,
      agentHookAdmission: { version: 3, phase: 'settled' }
    })
    const dispatcher = new RpcDispatcher({
      runtime: new OrcaRuntimeService(store),
      methods: CLIENT_UI_METHODS
    })

    try {
      const localReply = await dispatcher.dispatch({
        id: 'cli-v3',
        authToken: 'test',
        method: 'settings.update',
        params: { agentStatusHooksEnabled: false }
      })
      expect(existsSync(managedHooksPath)).toBe(true)
      expect(localReply).toMatchObject({
        ok: true,
        result: {
          settings: { agentStatusHooksEnabled: false },
          agentHookStatuses: expect.arrayContaining([
            expect.objectContaining({
              agent: 'dsh',
              state: 'error',
              configPath: legacyConfigPath,
              detail: expect.stringContaining('EACCES')
            })
          ])
        }
      })

      // Paired and plugin callers must never receive host filesystem paths in agentHookStatuses.
      for (const options of [
        { callerScope: paired, pairedDeviceId: 'desktop-1' },
        { plugin: { key: 'test-plugin', name: 'Test Plugin' } }
      ] satisfies RpcDispatchStreamingOptions[]) {
        const reply = await dispatcher.dispatch(
          {
            id: 'restricted',
            authToken: 'test',
            method: 'settings.update',
            params: { agentStatusHooksEnabled: false }
          },
          options
        )
        expect(reply.ok).toBe(true)
        if (reply.ok) {
          expect(reply.result).not.toHaveProperty('agentHookStatuses')
        }
      }

      // Pre-v3 profiles use runManagedHookReconcile and must return removal errors too.
      const legacyStore = createSqliteTestStore(Store, {
        dataFile: join(root, 'hooks-pre-v3.json')
      })
      legacyStore.updateSettings({
        agentStatusHooksEnabled: true,
        agentHookAdmission: undefined
      })
      const legacyReply = await new RpcDispatcher({
        runtime: new OrcaRuntimeService(legacyStore),
        methods: CLIENT_UI_METHODS
      }).dispatch({
        id: 'cli-legacy',
        authToken: 'test',
        method: 'settings.update',
        params: { agentStatusHooksEnabled: false }
      })
      expect(legacyReply).toMatchObject({
        ok: true,
        result: {
          settings: { agentStatusHooksEnabled: false },
          agentHookStatuses: expect.arrayContaining([
            expect.objectContaining({
              agent: 'dsh',
              state: 'error',
              configPath: legacyConfigPath,
              detail: expect.stringContaining('EACCES')
            })
          ])
        }
      })
    } finally {
      chmodSync(legacyDir, 0o700)
      process.chdir(originalCwd)
    }
  }
)
