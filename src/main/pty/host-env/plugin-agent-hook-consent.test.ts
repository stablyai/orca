import { defaultAgyUnifiedLogin } from '../../antigravity/credentials/native-credential-slot'
import { assemblePtySpawnLaunchOptions } from '../../ipc/pty/spawn/spawn-options-assembly'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { projectHostSetupProjectionFromRepos } from '#shared/project/host-setup/project-host-setup-projection'
import { composeWorktreeId } from '#shared/worktree/id'
import { waitingPlugins } from '../../agent-hooks/installation/managed-agent-hook-status-report'
import { installManagedAgentHooks } from '../../agent-hooks/installation/managed-agent-hook-controls'
import { reconcileStartupManagedAgentHooks } from '../../agent-hooks/installation/managed-agent-hook-startup'
import { openCodeHookService, openCode2HookService } from '../../opencode/status-hooks/hook-service'
import type { AgentHookWriteTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { getDefaultPiAgentDir } from '../../pi/managed-extensions/titlebar-extension-service'
import { __resetShellStartupEnvCache } from '../shell-startup/shell-startup-env'
import { ptyHookSettings } from '../../agent-hooks/installation/agent-hook-host-settings'
import { refreshInstalledOpenCodeStatusPlugins } from '../../opencode/status-hooks/opencode-status-plugin-startup-refresh'
import { pathToFileURL } from 'node:url'
import { getManagedDataAccountService } from '../../managed-data-accounts/service'
import { environmentForStructuredOpenCodeAccountHome } from '../../opencode/accounts/opencode-structured-account-home'
import { scrubOpenCodeAcpEnvironment } from '../../opencode/acp/opencode-acp-environment'
import {
  openCodeDiscoveryConfigLocations,
  openCodeLaunchConfigLocations
} from '../../mcp-servers/agent-configs/opencode-mcp-config-locations'
import { openCodeModelConfigFiles } from '../../opencode/model-launch/opencode-model-config-files'
import { buildPtyHostEnv } from './assembly'
import type { BuildPtyHostEnvOptions } from './types'

const ISOLATED_ENV_KEYS =
  'HOME USERPROFILE HOMEDRIVE HOMEPATH SHELL PATH XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME CODEX_HOME CLAUDE_CONFIG_DIR OPENCODE_CONFIG OPENCODE_CONFIG_DIR OPENCODE_DB OPENCODE_AUTH_CONTENT ORCA_OPENCODE_ACCOUNT_FOLDERS ORCA_OPENCODE_AGENT ORCA_OPENCODE_CONFIG_DIR ORCA_OPENCODE_SOURCE_CONFIG_DIR ORCA_OPENCODE_PLUGIN_API MIMOCODE_HOME MIMOCODE_CONFIG_DIR ORCA_MIMOCODE_HOME ORCA_MIMOCODE_SOURCE_HOME ORCA_MIMOCODE_CONFIG_DIR ORCA_MIMOCODE_SOURCE_CONFIG_DIR PI_CODING_AGENT_DIR ORCA_PI_SOURCE_AGENT_DIR ORCA_PI_CODING_AGENT_DIR ORCA_OMP_SOURCE_AGENT_DIR ORCA_OMP_CODING_AGENT_DIR ORCA_OMP_STATUS_EXTENSION PRIME_AGENT_CODING_AGENT_DIR ORCA_PRIME_AGENT_SOURCE_AGENT_DIR ORCA_PRIME_AGENT_STATUS_EXTENSION PI_CONFIG_DIR'.split(
    ' '
  )

describe('local plugin selection', () => {
  let root = ''
  let tempHome = ''
  let userData = ''
  let xdgConfigHome = ''
  let xdgDataHome = ''
  let piDir = ''
  let ompDir = ''
  let primeDir = ''

  function assertInsideRoot(targetPath: string | undefined): string {
    expect(targetPath).toBeTruthy()
    const [r, t] = [resolve(root), resolve(targetPath ?? '')]
    expect(t === r || t.startsWith(`${r}${sep}`)).toBe(true)
    return t
  }

  function writeFixture(filePath: string, content: string): string {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, content, 'utf8')
    return filePath
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-plugin-v3-'))
    ;[tempHome, userData, xdgConfigHome, xdgDataHome, piDir, ompDir, primeDir] =
      'home userData xdg-config xdg-data pi-agent omp-agent prime-agent'
        .split(' ')
        .map((segment) => join(root, segment))
    ;[tempHome, userData].forEach((dir) => mkdirSync(dir, { recursive: true }))

    for (const key of ISOLATED_ENV_KEYS) {
      vi.stubEnv(key, undefined)
    }
    Object.assign(process.env, {
      HOME: tempHome,
      USERPROFILE: tempHome,
      SHELL: '/bin/sh',
      XDG_CONFIG_HOME: xdgConfigHome,
      XDG_DATA_HOME: xdgDataHome,
      CODEX_HOME: join(root, 'codex-home'),
      CLAUDE_CONFIG_DIR: join(root, 'claude-config'),
      PI_CODING_AGENT_DIR: piDir,
      ORCA_PI_SOURCE_AGENT_DIR: piDir,
      ORCA_OMP_SOURCE_AGENT_DIR: ompDir,
      PRIME_AGENT_CODING_AGENT_DIR: primeDir,
      ORCA_PRIME_AGENT_SOURCE_AGENT_DIR: primeDir
    })
    __resetShellStartupEnvCache()
    const noop = () => {}
    setAppEnvironment({
      getPath: () => userData,
      getAppPath: () => userData,
      getVersion: () => '0.0.0',
      isPackaged: () => false,
      getCliLauncherPath: () => join(root, 'orca'),
      onWillQuit: noop,
      exit: noop,
      getAppMetrics: () => []
    })
    ;[
      resolveOpenCodeConfigDirectory(),
      getDefaultPiAgentDir('pi', undefined),
      getDefaultPiAgentDir('omp', undefined),
      getDefaultPiAgentDir('prime-agent', undefined)
    ].forEach((dir) => assertInsideRoot(dir))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    waitingPlugins.clear()
    vi.unstubAllEnvs()
    __resetShellStartupEnvCache()
    if (root && resolve(root).startsWith(`${resolve(tmpdir())}${sep}`)) {
      rmSync(root, { recursive: true, force: true })
    }
    root = ''
  })

  function selected(...selectedHookIds: AgentHookWriteTarget[]): GlobalSettings {
    return {
      ...getDefaultSettings(tempHome),
      agentStatusHooksEnabled: true,
      agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds }
    }
  }

  function launch(
    settings: GlobalSettings,
    opts: Partial<BuildPtyHostEnvOptions>,
    env: Record<string, string> = {}
  ) {
    return buildPtyHostEnv(
      'plugin-test',
      { HOME: tempHome, ...env },
      {
        isPackaged: false,
        userDataPath: userData,
        selectedCodexHomePath: null,
        ...ptyHookSettings(() => settings, opts.isWsl === true).options(),
        ...opts
      }
    )
  }

  async function terminal(
    isWsl: boolean,
    project: Record<string, string>,
    pane: Record<string, string> = {}
  ) {
    const repo = { id: 'api', displayName: 'API', path: tempHome, badgeColor: '', addedAt: 1 }
    const { projects, setups } = projectHostSetupProjectionFromRepos([repo])
    const store = partialRuntimeStore({
      getRepo: () => repo,
      getRepos: () => [repo],
      getProjects: () => projects.map((p) => ({ ...p, config: { envVars: project } })),
      getProjectHostSetups: () => [...setups]
    })
    const { spawnOptions } = await assemblePtySpawnLaunchOptions({
      args: { cols: 80, rows: 24, worktreeId: composeWorktreeId(repo.id, repo.path) },
      env: launch(waitingSettings(), { isWsl }, pane),
      envToDelete: [],
      launchCommand: undefined,
      cwd: tempHome,
      isDaemonHostSpawn: true,
      preAdoptedStablePane: false,
      isNewSession: true,
      codexRuntime: isWsl ? 'wsl' : 'host',
      expectedWslDistro: null,
      requestedAgentTeamsPath: undefined,
      selectedCodexHomePath: null,
      shellOverride: undefined,
      paneKey: null,
      sessionId: undefined,
      spawnIntent: undefined,
      store,
      claudeAuth: null
    })
    return spawnOptions.env
  }

  it.each([
    ['1', '0'],
    ['0', '1']
  ])('lets a terminal project override host login %s with %s', async (host, project) => {
    vi.stubEnv('AGY_UNIFIED_LOGIN', host)
    vi.stubEnv('ORCA_AGY_LOGIN_DEFAULT', undefined)
    const pane = await terminal(false, { AGY_UNIFIED_LOGIN: project })
    expect(pane?.AGY_UNIFIED_LOGIN).toBe(project)
  })

  it('lets the project choose the terminal login when Orca supplied the host default', async () => {
    vi.stubEnv('AGY_UNIFIED_LOGIN', undefined)
    vi.stubEnv('ORCA_AGY_LOGIN_DEFAULT', undefined)
    defaultAgyUnifiedLogin(process.env)
    const project = { AGY_UNIFIED_LOGIN: '0' }
    expect((await terminal(false, project))?.AGY_UNIFIED_LOGIN).toBe('0')
    expect((await terminal(false, {}))?.AGY_UNIFIED_LOGIN).toBe('1')
    expect((await terminal(false, project, { AGY_UNIFIED_LOGIN: '1' }))?.AGY_UNIFIED_LOGIN).toBe(
      '1'
    )
  })

  it('leaves a Windows login explicitly forwarded to WSL intact', async () => {
    vi.stubEnv('AGY_UNIFIED_LOGIN', '0')
    vi.stubEnv('WSLENV', 'AGY_UNIFIED_LOGIN/u')
    const pane = await terminal(true, {})
    expect(pane?.AGY_UNIFIED_LOGIN).toBeUndefined()
    expect({ ...process.env, ...pane }.AGY_UNIFIED_LOGIN).toBe('0')
  })

  const startup = (state: GlobalSettings) =>
    reconcileStartupManagedAgentHooks({
      getSettings: () => state,
      isQuitting: () => false,
      shouldHydrateShellPath: false
    })

  it('does not add files to enabled homes on startup', async () => {
    mkdirSync(piDir)
    const settings = selected('pi')
    settings.agentCmdOverrides = { pi: process.execPath }
    await startup(settings)
    expect(existsSync(join(piDir, 'extensions'))).toBe(false)
  })
  it('keeps Windows Pi files out of an automatically disabled WSL launch', () => {
    launch(waitingSettings(), { isWsl: true, launchAgent: 'pi', launchCommand: 'pi' })
    expect(existsSync(join(piDir, 'extensions'))).toBe(false)
  })

  it('cleans up older plugin files at disabled startup and keeps them gone on launch', async () => {
    const settings = {
      ...selected(),
      agentStatusHooksEnabled: false,
      agentHookAdmission: undefined
    }
    const file = writeFixture(
      join(piDir, 'extensions', 'orca-prefill.ts'),
      '// @orca-managed-pi-extension'
    )
    await startup(settings)
    launch(settings, { launchAgent: 'pi', launchCommand: 'pi' })
    expect(existsSync(file)).toBe(false)
  })
  const pluginAgents = ['opencode', 'opencode2', 'pi', 'omp'] as const
  function waitingSettings(): GlobalSettings {
    return {
      ...selected(),
      agentStatusHooksEnabled: false,
      agentHookAdmission: { version: 3, phase: 'waiting', autoOff: true },
      agentCmdOverrides: Object.fromEntries(
        pluginAgents.map((agent) => [agent, `"${process.execPath}"`])
      )
    }
  }

  const plugin = (dir: string, agent = 'opencode') =>
    join(dir, 'plugins', `orca-${agent}-status.js`)

  it('installs only selected status files in explicit and bare shells, retaining fresh OMP config', () => {
    const status = (dir: string) => existsSync(join(dir, 'extensions', 'orca-agent-status.ts'))
    for (const dir of [piDir, ompDir, primeDir]) {
      mkdirSync(dir)
    }
    const bare = launch(selected('pi'), { agentsOnPath: new Set(['pi', 'omp']) })
    expect([status(piDir), status(ompDir)]).toEqual([true, false])
    expect(bare.ORCA_OMP_STATUS_EXTENSION).toBe(join(ompDir, 'extensions', 'orca-agent-status.ts'))
    const omp = launch(selected('pi'), { launchAgent: 'omp', launchCommand: 'omp' })
    expect(status(ompDir)).toBe(false)
    expect(existsSync(join(ompDir, 'extensions', 'orca-prefill.ts'))).toBe(false)
    expect(existsSync(join(ompDir, 'extensions', 'orca-titlebar-spinner.ts'))).toBe(false)
    assertInsideRoot(omp.ORCA_OMP_FRESH_CONFIG)
    launch(selected('omp'), { launchAgent: 'omp', launchCommand: 'omp' })
    expect(status(ompDir)).toBe(true)
    launch(selected('pi'), { launchAgent: 'prime-agent', launchCommand: 'prime-agent' })
    expect(status(primeDir)).toBe(false)
    launch(selected('prime-agent'), { launchAgent: 'prime-agent', launchCommand: 'prime-agent' })
    expect(status(primeDir)).toBe(true)
  })

  it('leaves Chat untouched until the user enables one agent', async () => {
    const settings = waitingSettings()
    const source = join(root, 'custom')
    const name = '.orca-opencode-overlay-manifest.json'
    const saved = writeFixture(join(source, name), '{"user":"mine"}')
    const env = launch(
      settings,
      { agentsOnPath: new Set(['opencode', 'opencode2']) },
      { OPENCODE_CONFIG_DIR: source }
    )
    const copy = assertInsideRoot(env.ORCA_OPENCODE_CONFIG_DIR)
    const status = plugin(copy)
    const fallback = assertInsideRoot(env.ORCA_OMP_STATUS_EXTENSION)
    expect(env.ORCA_OPENCODE_AGENT).toBe('opencode')
    expect(readFileSync(saved, 'utf8')).toBe('{"user":"mine"}')
    expect(JSON.parse(readFileSync(join(copy, name), 'utf8')).topLevelEntries).toEqual([])
    writeFixture(join(source, 'later.txt'), 'keep')
    await startup({
      ...settings,
      agentHookAdmission: { version: 3, phase: 'settled', autoOff: true }
    })
    expect([status, fallback].some(existsSync)).toBe(false)
    await startup(selected('opencode'))
    expect(existsSync(status)).toBe(true)
    expect(existsSync(join(copy, 'later.txt'))).toBe(false)
    expect(existsSync(fallback)).toBe(false)
    await startup(selected('omp'))
    expect(existsSync(fallback)).toBe(true)
  })

  it.each(['user', 'older'] as const)(
    'protects %s plugin destinations at install, launch and refresh',
    async (owner) => {
      const config = resolveOpenCodeConfigDirectory()
      const settings = selected(...pluginAgents)
      const old = owner === 'older'
      const seed = (file: string, marker: string) =>
        writeFixture(file, old ? `// older ${marker}` : 'mine')
      const files = [piDir, ompDir].map((dir) =>
        seed(join(dir, 'extensions', 'orca-agent-status.ts'), '@orca-managed-pi-extension')
      )
      const source = join(root, 'source')
      mkdirSync(source)
      for (const [agent, service] of [
        ['opencode', openCodeHookService],
        ['opencode2', openCode2HookService]
      ] as const) {
        service.buildPtyEnv(agent, undefined, config, 'waiting')
        const copy = service.buildPtyEnv(
          `${agent}-copy`,
          source,
          config,
          'waiting'
        ).OPENCODE_CONFIG_DIR
        for (const dir of [config, assertInsideRoot(copy)]) {
          files.push(seed(plugin(dir, agent), 'ORCA_AGENT_HOOK_PORT'))
          files.push(
            seed(join(dir, 'plugins', `orca-${agent}-status-tui`, 'tui.js'), 'ORCA_AGENT_HOOK_PORT')
          )
        }
      }
      const env = launch(waitingSettings(), { agentsOnPath: new Set(['pi', 'omp']) })
      if (!old) {
        expect(env.ORCA_OMP_STATUS_EXTENSION).not.toBe(files[1])
      }
      const result = await installManagedAgentHooks(settings, { agents: pluginAgents })
      expect(result).toMatchObject(
        pluginAgents.map((agent) =>
          old ? { agent, state: 'installed' } : { agent, state: 'error', errorCode: 'EEXIST' }
        )
      )
      const verify = () => {
        for (const file of files) {
          const contents = readFileSync(file, 'utf8')
          if (old) {
            expect(contents).not.toContain('// older')
          } else {
            expect(contents).toBe('mine')
          }
        }
      }
      verify()
      refreshInstalledOpenCodeStatusPlugins(settings)
      for (const launchAgent of ['opencode', 'opencode2'] as const) {
        launch(settings, { launchAgent })
      }
      verify()
    }
  )

  function seedManagedOpenCodeAccount(active: boolean): {
    id: string
    data: string
    state: string
  } {
    const id = 'aaaaaaaa-0000-4000-8000-000000000001'
    const base = join(userData, 'managed-data-accounts', 'opencode')
    const data = join(base, id, 'data')
    const state = join(base, id, 'state')
    mkdirSync(data, { recursive: true, mode: 0o700 })
    mkdirSync(state, { recursive: true, mode: 0o700 })
    writeFileSync(
      join(base, 'accounts.json'),
      JSON.stringify({
        accounts: [{ id, label: 'Work', integrations: [], createdAt: 1 }],
        activeAccountId: active ? id : null
      }),
      { mode: 0o600 }
    )
    return { id, data, state }
  }

  it('gives managed OpenCode accounts the folder-restore config with hooks on and off, keeps user OPENCODE_CONFIG, and gives System accounts nothing', async () => {
    const account = seedManagedOpenCodeAccount(true)
    const userState = join(root, 'xdg-state')
    vi.stubEnv('XDG_STATE_HOME', userState)
    vi.stubEnv('OPENCODE_DB', '/user/custom.db')
    const expectedConfig = join(userData, 'opencode-account-folders', 'opencode.json')
    const hooksOff: GlobalSettings = { ...selected(), agentStatusHooksEnabled: false }

    for (const settings of [selected('opencode2'), hooksOff]) {
      const env = launch(settings, { launchAgent: 'opencode2', launchCommand: 'opencode2' })
      expect(env.OPENCODE_CONFIG).toBe(expectedConfig)
      expect(existsSync(expectedConfig)).toBe(true)
      expect(JSON.parse(env.ORCA_OPENCODE_ACCOUNT_FOLDERS ?? 'null')).toEqual({
        userDataHome: xdgDataHome,
        userStateHome: userState,
        accountDataHome: account.data,
        accountStateHome: account.state,
        userDb: '/user/custom.db'
      })
    }

    // User's own OPENCODE_CONFIG wins (from pane env or inherited process.env).
    const userConfig = join(root, 'user-opencode.json')
    const withExplicit = launch(
      hooksOff,
      { launchAgent: 'opencode2', launchCommand: 'opencode2' },
      { OPENCODE_CONFIG: userConfig }
    )
    expect(withExplicit.OPENCODE_CONFIG).toBe(userConfig)
    expect(withExplicit.ORCA_OPENCODE_ACCOUNT_FOLDERS).toBeUndefined()

    // System account, other agents, and nested launches get nothing and drop our inherited values.
    const inheritedOurs = {
      OPENCODE_CONFIG: expectedConfig,
      ORCA_OPENCODE_ACCOUNT_FOLDERS: '{"userDataHome":null}'
    }
    const systemEnv = launch(
      selected('opencode2'),
      { launchAgent: 'opencode2', launchCommand: 'opencode2' },
      { ...inheritedOurs, ORCA_DATA_ACCOUNT_ID: 'system' }
    )
    expect(systemEnv.OPENCODE_CONFIG).toBeUndefined()
    expect(systemEnv.ORCA_OPENCODE_ACCOUNT_FOLDERS).toBeUndefined()

    const otherAgent = launch(selected('pi'), { launchAgent: 'claude' }, inheritedOurs)
    expect(otherAgent.OPENCODE_CONFIG).toBeUndefined()
    expect(otherAgent.ORCA_OPENCODE_ACCOUNT_FOLDERS).toBeUndefined()

    // Chats and bots keep the private variable for managed accounts and strip it for System accounts.
    const managedAccounts = getManagedDataAccountService()
    const chatManaged = environmentForStructuredOpenCodeAccountHome(
      { kind: 'opencode', locator: { kind: 'managed', managedProfileId: account.id } },
      {
        managedAccounts,
        baseEnvironment: { XDG_DATA_HOME: xdgDataHome, XDG_STATE_HOME: userState }
      }
    )
    const managedRemoved = scrubOpenCodeAcpEnvironment(chatManaged, inheritedOurs, userData)
    expect(chatManaged.OPENCODE_CONFIG).toBe(expectedConfig)
    expect(chatManaged.ORCA_OPENCODE_ACCOUNT_FOLDERS).toBeTruthy()
    expect(managedRemoved).not.toContain('ORCA_OPENCODE_ACCOUNT_FOLDERS')
    expect(managedRemoved).not.toContain('OPENCODE_CONFIG')

    const chatSystem = environmentForStructuredOpenCodeAccountHome(
      { kind: 'opencode', locator: { kind: 'unmanaged' } },
      { managedAccounts, baseEnvironment: { ...inheritedOurs, XDG_DATA_HOME: xdgDataHome } }
    )
    const systemRemoved = scrubOpenCodeAcpEnvironment(chatSystem, inheritedOurs, userData)
    expect(chatSystem.OPENCODE_CONFIG).toBeUndefined()
    expect(chatSystem.ORCA_OPENCODE_ACCOUNT_FOLDERS).toBeUndefined()
    expect(systemRemoved).toContain('ORCA_OPENCODE_ACCOUNT_FOLDERS')
    expect(systemRemoved).toContain('OPENCODE_CONFIG')

    // Our fixed config file is never offered as an editable user file.
    const mcpCtx = {
      env: { OPENCODE_CONFIG: expectedConfig },
      homeDir: tempHome,
      platform: process.platform
    }
    const discovered = await openCodeDiscoveryConfigLocations(mcpCtx, undefined, [])
    expect(discovered.map((entry) => entry.path)).not.toContain(expectedConfig)
    const launched = await openCodeLaunchConfigLocations(mcpCtx, { openCodeRelease: 2 })
    expect(launched.map((entry) => entry.path)).not.toContain(expectedConfig)
    expect(
      openCodeModelConfigFiles({
        env: { OPENCODE_CONFIG: expectedConfig },
        homePath: tempHome,
        directory: tempHome
      })
    ).not.toContain(expectedConfig)
  })

  it('loads the real server-only account folders plugin and restores process and shell XDG values', async () => {
    const account = seedManagedOpenCodeAccount(true)
    const env = launch(
      { ...selected(), agentStatusHooksEnabled: false },
      { launchAgent: 'opencode2', launchCommand: 'opencode2' }
    )
    const configPath = assertInsideRoot(env.OPENCODE_CONFIG)
    const config = JSON.parse(readFileSync(configPath, 'utf8')) as { plugins: string[] }
    expect(config.plugins).toEqual(['./plugin'])

    const pluginDir = resolve(dirname(configPath), config.plugins[0]!)
    const pkg = JSON.parse(readFileSync(join(pluginDir, 'package.json'), 'utf8')) as {
      exports?: Record<string, string>
    }
    expect(pkg.exports?.['./server']).toBe('./server.js')
    expect(pkg.exports?.['./tui']).toBeUndefined()

    const serverEntry = resolve(pluginDir, pkg.exports!['./server']!)
    const loadServer = async (
      caseName: string,
      processEnv: Record<string, string | undefined>
    ): Promise<{
      afterLoad: Record<string, string | undefined>
      mod: { setup: (ctx: unknown) => Promise<() => Promise<void>> }
    }> => {
      const keys = [
        'XDG_DATA_HOME',
        'XDG_STATE_HOME',
        'OPENCODE_DB',
        'OPENCODE_CONFIG',
        'ORCA_OPENCODE_ACCOUNT_FOLDERS'
      ]
      const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
      try {
        for (const key of keys) {
          if (processEnv[key] === undefined) {
            delete process.env[key]
          } else {
            process.env[key] = processEnv[key]
          }
        }
        const url = `${pathToFileURL(serverEntry).href}?case=${caseName}`
        const imported = (await import(/* @vite-ignore */ url)) as {
          default: { setup: (ctx: unknown) => Promise<() => Promise<void>> }
        }
        return {
          afterLoad: Object.fromEntries(keys.map((key) => [key, process.env[key]])),
          mod: imported.default
        }
      } finally {
        for (const key of keys) {
          if (saved[key] === undefined) {
            delete process.env[key]
          } else {
            process.env[key] = saved[key]
          }
        }
      }
    }

    // 1. Restores set user values on load.
    const setPayload = JSON.stringify({
      userDataHome: '/user/data',
      userStateHome: '/user/state',
      accountDataHome: account.data,
      accountStateHome: account.state,
      userDb: '/user/db.sqlite'
    })
    const setRun = await loadServer('set', {
      XDG_DATA_HOME: account.data,
      XDG_STATE_HOME: account.state,
      OPENCODE_DB: 'opencode.db',
      OPENCODE_CONFIG: configPath,
      ORCA_OPENCODE_ACCOUNT_FOLDERS: setPayload
    })
    expect(setRun.afterLoad.XDG_DATA_HOME).toBe('/user/data')
    expect(setRun.afterLoad.XDG_STATE_HOME).toBe('/user/state')

    // 2. Deletes XDG vars when user had them unset.
    const unsetPayload = JSON.stringify({
      userDataHome: null,
      userStateHome: null,
      accountDataHome: account.data,
      accountStateHome: account.state,
      userDb: null
    })
    const unsetRun = await loadServer('unset', {
      XDG_DATA_HOME: account.data,
      XDG_STATE_HOME: account.state,
      OPENCODE_DB: 'opencode.db',
      OPENCODE_CONFIG: configPath,
      ORCA_OPENCODE_ACCOUNT_FOLDERS: unsetPayload
    })
    expect(unsetRun.afterLoad.XDG_DATA_HOME).toBeUndefined()
    expect(unsetRun.afterLoad.XDG_STATE_HOME).toBeUndefined()

    // 3. Leaves non-account folders untouched on load, and still registers the shell hook when already restored.
    const otherRun = await loadServer('other', {
      XDG_DATA_HOME: '/custom/data',
      XDG_STATE_HOME: '/custom/state',
      OPENCODE_DB: 'opencode.db',
      OPENCODE_CONFIG: configPath,
      ORCA_OPENCODE_ACCOUNT_FOLDERS: setPayload
    })
    expect(otherRun.afterLoad.XDG_DATA_HOME).toBe('/custom/data')
    expect(otherRun.afterLoad.XDG_STATE_HOME).toBe('/custom/state')

    let shellHandler: ((event: { env: Record<string, string | undefined> }) => void) | undefined
    const dispose = await otherRun.mod.setup({
      shell: {
        hook: async (
          name: string,
          fn: (event: { env: Record<string, string | undefined> }) => void
        ) => {
          if (name === 'create.before') {
            shellHandler = fn
          }
          return { dispose: async () => {} }
        }
      }
    })
    expect(shellHandler).toBeTypeOf('function')

    const shellEvent = {
      env: {
        XDG_DATA_HOME: account.data,
        XDG_STATE_HOME: account.state,
        OPENCODE_DB: 'opencode.db',
        OPENCODE_CONFIG: configPath,
        ORCA_OPENCODE_ACCOUNT_FOLDERS: setPayload
      } as Record<string, string | undefined>
    }
    shellHandler!(shellEvent)
    expect(shellEvent.env).toEqual({
      XDG_DATA_HOME: '/user/data',
      XDG_STATE_HOME: '/user/state',
      OPENCODE_DB: '/user/db.sqlite'
    })

    const unsetShellEvent = {
      env: {
        XDG_DATA_HOME: '/custom/data',
        XDG_STATE_HOME: account.state,
        OPENCODE_DB: 'opencode.db',
        OPENCODE_CONFIG: configPath,
        ORCA_OPENCODE_ACCOUNT_FOLDERS: unsetPayload
      } as Record<string, string | undefined>
    }
    shellHandler!(unsetShellEvent)
    expect(unsetShellEvent.env).toEqual({ XDG_DATA_HOME: '/custom/data' })
    await dispose()
  })
})
