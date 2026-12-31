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
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { createDaemonPtyEnvironment } from '../../daemon/pty-subprocess/spawn-environment'
import { buildInheritedLocalPtyEnvironment } from '../../providers/local-pty/local-pty-spawn-environment'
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

  function addOpenCodeAccount() {
    const id = 'aaaaaaaa-0000-4000-8000-000000000001'
    const accounts = join(userData, 'managed-data-accounts', 'opencode')
    const [data, state] = [join(accounts, id, 'data'), join(accounts, id, 'state')]
    ;[data, state].forEach((dir) => mkdirSync(dir, { recursive: true, mode: 0o700 }))
    const account = { id, label: 'Work', integrations: [], createdAt: 1 }
    writeFileSync(
      join(accounts, 'accounts.json'),
      JSON.stringify({ accounts: [account], activeAccountId: id }),
      { mode: 0o600 }
    )
    return { id, data, state }
  }

  const openCodeConfig = () => join(userData, 'opencode-account-folders', 'opencode.json')

  function launchOpenCode(env: Record<string, string> = {}, hooks = false) {
    return launch(
      { ...selected('opencode2'), agentStatusHooksEnabled: hooks },
      { launchAgent: 'opencode2', launchCommand: 'opencode2' },
      env
    )
  }

  function chatEnvironment(
    locator: { kind: 'managed'; managedProfileId: string } | { kind: 'unmanaged' },
    baseEnvironment: Record<string, string>
  ) {
    const env = environmentForStructuredOpenCodeAccountHome(
      { kind: 'opencode', locator },
      { managedAccounts: getManagedDataAccountService(), baseEnvironment }
    )
    const removed = scrubOpenCodeAcpEnvironment(env, baseEnvironment, userData)
    return {
      ...baseEnvironment,
      ...env,
      ...Object.fromEntries(removed.map((key) => [key, undefined]))
    }
  }

  it.each([true, false])(
    'tells OpenCode the user folders behind an added account (hooks %s)',
    (hooks) => {
      const account = addOpenCodeAccount()
      const env = launchOpenCode({ OPENCODE_DB: '/user/custom.db' }, hooks)
      expect(env.XDG_DATA_HOME).toBe(account.data)
      expect(env.OPENCODE_CONFIG).toBe(openCodeConfig())
      expect(JSON.parse(env.ORCA_OPENCODE_ACCOUNT_FOLDERS!)).toEqual({
        configPath: openCodeConfig(),
        accountDataHome: account.data,
        accountStateHome: account.state,
        userDataHome: xdgDataHome,
        userStateHome: null,
        userDatabase: '/user/custom.db'
      })
    }
  )

  it('finds user folders exported only by the shell startup file', () => {
    addOpenCodeAccount()
    vi.stubEnv('XDG_DATA_HOME', undefined)
    writeFixture(
      join(tempHome, '.bash_profile'),
      'export XDG_DATA_HOME=/big/share\nexport XDG_STATE_HOME="$(pick)/state"\nexport OPENCODE_DB=/big/mine.db\n'
    )
    const env = launchOpenCode({ SHELL: '/bin/bash' })
    expect(JSON.parse(env.ORCA_OPENCODE_ACCOUNT_FOLDERS!)).toMatchObject({
      userDataHome: '/big/share',
      userStateHome: null,
      userDatabase: '/big/mine.db'
    })
    // The status plugin restores from this one, and either plugin may run first.
    expect(JSON.parse(env.ORCA_DATA_ACCOUNT_ORIGINAL_ENV!)).toMatchObject({
      XDG_DATA_HOME: '/big/share',
      OPENCODE_DB: '/big/mine.db'
    })
  })

  it('starts the account without the folders config when it cannot be written', () => {
    const account = addOpenCodeAccount()
    writeFixture(dirname(openCodeConfig()), 'a file where the folder goes')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const env of [
      launchOpenCode(),
      chatEnvironment({ kind: 'managed', managedProfileId: account.id }, {})
    ]) {
      expect(env.XDG_DATA_HOME).toBe(account.data)
      expect(env.OPENCODE_CONFIG).toBeUndefined()
      expect(env.ORCA_OPENCODE_ACCOUNT_FOLDERS).toBeUndefined()
    }
    expect(warn).toHaveBeenCalled()
  })

  it("keeps the user's own OPENCODE_CONFIG", () => {
    const account = addOpenCodeAccount()
    const own = { OPENCODE_CONFIG: join(root, 'mine.json') }
    for (const env of [
      launchOpenCode(own),
      chatEnvironment({ kind: 'managed', managedProfileId: account.id }, own)
    ]) {
      expect(env).toMatchObject(own)
      expect(env.ORCA_OPENCODE_ACCOUNT_FOLDERS).toBeUndefined()
    }
  })

  it('never carries the folders config, even another Orca’s, past the account it was set for', () => {
    const account = addOpenCodeAccount()
    const nested = launchOpenCode()
    userData = join(root, 'second-orca')
    addOpenCodeAccount()

    vi.stubEnv('OPENCODE_CONFIG', nested.OPENCODE_CONFIG)
    vi.stubEnv('ORCA_OPENCODE_ACCOUNT_FOLDERS', nested.ORCA_OPENCODE_ACCOUNT_FOLDERS)
    for (const env of [
      createDaemonPtyEnvironment({ env: {} } as Parameters<typeof createDaemonPtyEnvironment>[0]),
      buildInheritedLocalPtyEnvironment({}),
      launchOpenCode({ ...nested, ORCA_DATA_ACCOUNT_ID: 'system' }),
      launch(selected('pi'), { launchAgent: 'claude' }, nested),
      chatEnvironment({ kind: 'unmanaged' }, nested)
    ]) {
      expect(env.OPENCODE_CONFIG).toBeUndefined()
      expect(env.ORCA_OPENCODE_ACCOUNT_FOLDERS).toBeUndefined()
    }

    const managed = { kind: 'managed', managedProfileId: account.id } as const
    for (const env of [launchOpenCode(nested), chatEnvironment(managed, nested)]) {
      expect(env.OPENCODE_CONFIG).toBe(openCodeConfig())
      expect(JSON.parse(env.ORCA_OPENCODE_ACCOUNT_FOLDERS!).configPath).toBe(openCodeConfig())
    }
  })

  it('never offers the folders config as a file the user can edit', async () => {
    addOpenCodeAccount()
    const env = launchOpenCode()
    const context = { env, homeDir: tempHome, platform: process.platform }
    const offered = [
      ...(await openCodeDiscoveryConfigLocations(context, undefined, [])),
      ...(await openCodeLaunchConfigLocations(context, { openCodeRelease: 2 }))
    ].map((location) => location.path)
    offered.push(...openCodeModelConfigFiles({ env, homePath: tempHome, directory: tempHome }))
    expect(offered).not.toContain(openCodeConfig())
  })

  /** Loads the plugin from disk as OpenCode's server would, with `env` as its process environment. */
  async function loadFoldersPlugin(env: Record<string, string>) {
    for (const key of ['XDG_DATA_HOME', 'XDG_STATE_HOME', 'ORCA_OPENCODE_ACCOUNT_FOLDERS']) {
      vi.stubEnv(key, env[key])
    }
    const plugin = join(dirname(openCodeConfig()), 'plugin')
    const { exports } = JSON.parse(readFileSync(join(plugin, 'package.json'), 'utf8'))
    // A `./tui` part would restore in the terminal screen, which then restarts the service on System.
    expect(exports).toEqual({ './server': './server.js' })
    const url = pathToFileURL(join(plugin, exports['./server'])).href
    const module = await import(/* @vite-ignore */ `${url}?load=${randomUUID()}`)
    let runShellHook = (_event: { env: Record<string, string> }) => {}
    await module.default.setup({
      shell: {
        hook: async (name: string, hook: typeof runShellHook) => {
          expect(name).toBe('create.before')
          runShellHook = hook
        }
      }
    })
    return (shellEnv: Record<string, string>) => {
      const event = { env: { ...shellEnv } }
      runShellHook(event)
      return event.env
    }
  }

  it('gives what OpenCode starts the user folders and keeps ones Orca did not set', async () => {
    addOpenCodeAccount()
    const env = launchOpenCode({ XDG_STATE_HOME: '/user/state', OPENCODE_DB: '/user/custom.db' })
    const shell = await loadFoldersPlugin(env)
    expect(process.env.XDG_DATA_HOME).toBe(xdgDataHome)
    expect(process.env.XDG_STATE_HOME).toBe('/user/state')

    const restored = shell(env)
    expect(restored).toMatchObject({
      XDG_DATA_HOME: xdgDataHome,
      XDG_STATE_HOME: '/user/state',
      OPENCODE_DB: '/user/custom.db'
    })
    expect(restored).not.toHaveProperty('OPENCODE_CONFIG')
    expect(restored).not.toHaveProperty('ORCA_OPENCODE_ACCOUNT_FOLDERS')

    const changed = {
      XDG_DATA_HOME: '/project/data',
      OPENCODE_DB: '/project.db',
      OPENCODE_CONFIG: '/project.json'
    }
    expect(shell({ ...env, ...changed })).toMatchObject(changed)
  })

  it('unsets what the user never set', async () => {
    addOpenCodeAccount()
    vi.stubEnv('XDG_DATA_HOME', undefined)
    const env = launchOpenCode()
    const shell = await loadFoldersPlugin(env)
    expect(process.env).not.toHaveProperty('XDG_DATA_HOME')
    expect(process.env).not.toHaveProperty('XDG_STATE_HOME')
    const restored = shell(env)
    for (const key of ['XDG_DATA_HOME', 'XDG_STATE_HOME', 'OPENCODE_DB']) {
      expect(restored).not.toHaveProperty(key)
    }
  })
})
