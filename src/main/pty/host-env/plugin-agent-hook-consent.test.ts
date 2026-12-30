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
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { changeBotToolEntries } from '../../bots/tools/bot-tools-file'
import { withTerminalMcpServers } from '../../mcp-servers/terminal/terminal-mcp-launch'
import {
  MANAGED_DATA_ACCOUNT_RESUME_ENV,
  SYSTEM_DATA_ACCOUNT_RESUME_ID
} from '../../../shared/agent-launch/environment/managed-data-account-resume'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { getDefaultPiAgentDir } from '../../pi/managed-extensions/titlebar-extension-service'
import { __resetShellStartupEnvCache } from '../shell-startup/shell-startup-env'
import { ptyHookSettings } from '../../agent-hooks/installation/agent-hook-host-settings'
import { refreshInstalledOpenCodeStatusPlugins } from '../../opencode/status-hooks/opencode-status-plugin-startup-refresh'
import { buildPtyHostEnv } from './assembly'
import type { BuildPtyHostEnvOptions } from './types'

const ISOLATED_ENV_KEYS =
  'HOME USERPROFILE HOMEDRIVE HOMEPATH SHELL PATH XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME CODEX_HOME CLAUDE_CONFIG_DIR OPENCODE_CONFIG_DIR OPENCODE_CONFIG_CONTENT OPENCODE_DB OPENCODE_AUTH_CONTENT ORCA_OPENCODE_AGENT ORCA_OPENCODE_CONFIG_DIR ORCA_OPENCODE_SOURCE_CONFIG_DIR ORCA_OPENCODE_PLUGIN_API ORCA_DATA_ACCOUNT_PROVIDER ORCA_DATA_ACCOUNT_DATA_HOME ORCA_DATA_ACCOUNT_STATE_HOME ORCA_DATA_ACCOUNT_CONFIG_HOME ORCA_DATA_ACCOUNT_ORIGINAL_ENV MIMOCODE_HOME MIMOCODE_CONFIG_DIR ORCA_MIMOCODE_HOME ORCA_MIMOCODE_SOURCE_HOME ORCA_MIMOCODE_CONFIG_DIR ORCA_MIMOCODE_SOURCE_CONFIG_DIR PI_CODING_AGENT_DIR ORCA_PI_SOURCE_AGENT_DIR ORCA_PI_CODING_AGENT_DIR ORCA_OMP_SOURCE_AGENT_DIR ORCA_OMP_CODING_AGENT_DIR ORCA_OMP_STATUS_EXTENSION PRIME_AGENT_CODING_AGENT_DIR ORCA_PRIME_AGENT_SOURCE_AGENT_DIR ORCA_PRIME_AGENT_STATUS_EXTENSION PI_CONFIG_DIR'.split(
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
    const startup = (state: GlobalSettings) =>
      reconcileStartupManagedAgentHooks({
        getSettings: () => state,
        isQuitting: () => false,
        shouldHydrateShellPath: false
      })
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

  function seedManagedOpenCodeAccount(): { dataHome: string; stateHome: string } {
    const id = '11111111-1111-4111-8111-111111111111'
    const accountRoot = join(userData, 'managed-data-accounts', 'opencode')
    const dataHome = join(accountRoot, id, 'data')
    const stateHome = join(accountRoot, id, 'state')
    mkdirSync(dataHome, { recursive: true })
    mkdirSync(stateHome, { recursive: true })
    writeFixture(
      join(accountRoot, 'accounts.json'),
      JSON.stringify({
        accounts: [{ id, label: 'Work', integrations: ['openai'], createdAt: 1 }],
        activeAccountId: id
      })
    )
    return { dataHome, stateHome }
  }

  async function assembleOpenCode(options: {
    settings: GlobalSettings
    launchAgent: 'opencode' | 'opencode2'
    launchCommand: string
    isDaemonHostSpawn: boolean
    env?: Record<string, string>
    isWsl?: boolean
    connectionId?: string
  }) {
    const repo = { id: 'api', displayName: 'API', path: tempHome, badgeColor: '', addedAt: 1 }
    const { projects, setups } = projectHostSetupProjectionFromRepos([repo])
    const store = partialRuntimeStore({
      getRepo: () => repo,
      getRepos: () => [repo],
      getProjects: () => [...projects],
      getProjectHostSetups: () => [...setups]
    })
    const initialEnv = options.isDaemonHostSpawn
      ? launch(
          options.settings,
          {
            isWsl: options.isWsl,
            launchAgent: options.launchAgent,
            launchCommand: options.launchCommand
          },
          options.env
        )
      : { HOME: tempHome, ...options.env }
    const { spawnOptions } = await assemblePtySpawnLaunchOptions({
      args: {
        cols: 80,
        rows: 24,
        launchAgent: options.launchAgent,
        connectionId: options.connectionId,
        worktreeId: composeWorktreeId(repo.id, repo.path)
      },
      env: initialEnv,
      envToDelete: [],
      launchCommand: options.launchCommand,
      cwd: tempHome,
      isDaemonHostSpawn: options.isDaemonHostSpawn,
      preAdoptedStablePane: false,
      isNewSession: true,
      codexRuntime: options.isWsl ? 'wsl' : 'host',
      expectedWslDistro: null,
      requestedAgentTeamsPath: undefined,
      selectedCodexHomePath: null,
      shellOverride: undefined,
      paneKey: null,
      sessionId: undefined,
      spawnIntent: undefined,
      getSettings: () => options.settings,
      store,
      claudeAuth: null
    })
    return spawnOptions.env ?? {}
  }

  it('restores host XDG folders for managed OpenCode 2 accounts when status hooks are off or waiting', async () => {
    const account = seedManagedOpenCodeAccount()
    const hostStateHome = join(root, 'xdg-state')
    vi.stubEnv('XDG_STATE_HOME', hostStateHome)
    const inline = JSON.stringify({ keep: true, plugin: ['file:///user/plugin'] })

    const offEnv = await assembleOpenCode({
      settings: selected(),
      launchAgent: 'opencode2',
      launchCommand: 'opencode2 --standalone',
      isDaemonHostSpawn: true,
      env: { OPENCODE_CONFIG_CONTENT: inline }
    })
    expect(offEnv.XDG_DATA_HOME).toBe(account.dataHome)
    expect(offEnv.XDG_STATE_HOME).toBe(account.stateHome)

    const parsed = JSON.parse(offEnv.OPENCODE_CONFIG_CONTENT)
    expect(parsed.keep).toBe(true)
    expect(parsed.plugin).toHaveLength(2)
    expect(parsed.plugin[0]).toBe('file:///user/plugin')
    const pluginDir = assertInsideRoot(fileURLToPath(parsed.plugin[1]))
    const pkgPath = join(pluginDir, 'package.json')
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
    const entryRel =
      typeof pkg.exports?.['.'] === 'string'
        ? pkg.exports['.']
        : typeof pkg.main === 'string'
          ? pkg.main
          : 'index.js'
    const entryPath = join(pluginDir, entryRel)
    const beforePkg = statSync(pkgPath)
    const beforeEntry = statSync(entryPath)

    // Waiting for the first hook choice and in-process spawns both attach without rewriting unchanged files.
    const waitingEnv = await assembleOpenCode({
      settings: waitingSettings(),
      launchAgent: 'opencode2',
      launchCommand: 'opencode2 --standalone',
      isDaemonHostSpawn: false,
      env: { OPENCODE_CONFIG_CONTENT: inline }
    })
    expect(waitingEnv.OPENCODE_CONFIG_CONTENT).toBe(offEnv.OPENCODE_CONFIG_CONTENT)
    expect(statSync(pkgPath).mtimeMs).toBe(beforePkg.mtimeMs)
    expect(statSync(entryPath).mtimeMs).toBe(beforeEntry.mtimeMs)

    // Unparseable JSONC inline config stays untouched.
    const jsonc = '/* comment */ {"keep":true}'
    const jsoncEnv = await assembleOpenCode({
      settings: selected(),
      launchAgent: 'opencode2',
      launchCommand: 'opencode2 --standalone',
      isDaemonHostSpawn: true,
      env: { OPENCODE_CONFIG_CONTENT: jsonc }
    })
    expect(jsoncEnv.OPENCODE_CONFIG_CONTENT).toBe(jsonc)

    // Load the generated folder the way OpenCode 2 does: package.json export -> default { id, setup }.
    const mod = await import(`${pathToFileURL(entryPath).href}?t=${Date.now()}`)
    expect(typeof mod.default?.id).toBe('string')
    expect(typeof mod.default?.setup).toBe('function')

    let hookHandler: ((event: { env: Record<string, string> }) => void) | undefined
    let disposed = false
    const shell = {
      hook: async (name: string, fn: (event: { env: Record<string, string> }) => void) => {
        expect(name).toBe('create.before')
        hookHandler = fn
        return {
          dispose: async () => {
            disposed = true
          }
        }
      }
    }

    vi.stubEnv('XDG_DATA_HOME', offEnv.XDG_DATA_HOME)
    vi.stubEnv('XDG_STATE_HOME', offEnv.XDG_STATE_HOME)
    vi.stubEnv('ORCA_DATA_ACCOUNT_DATA_HOME', offEnv.ORCA_DATA_ACCOUNT_DATA_HOME)
    vi.stubEnv('ORCA_DATA_ACCOUNT_STATE_HOME', offEnv.ORCA_DATA_ACCOUNT_STATE_HOME)
    vi.stubEnv('ORCA_DATA_ACCOUNT_ORIGINAL_ENV', offEnv.ORCA_DATA_ACCOUNT_ORIGINAL_ENV)

    const dispose = await mod.default.setup({ shell })
    expect(hookHandler).toBeTypeOf('function')

    const childWithHostVars: Record<string, string> = {
      XDG_DATA_HOME: account.dataHome,
      XDG_STATE_HOME: account.stateHome,
      ORCA_DATA_ACCOUNT_DATA_HOME: account.dataHome,
      ORCA_DATA_ACCOUNT_STATE_HOME: account.stateHome,
      ORCA_DATA_ACCOUNT_ORIGINAL_ENV: offEnv.ORCA_DATA_ACCOUNT_ORIGINAL_ENV
    }
    hookHandler!({ env: childWithHostVars })
    expect(childWithHostVars.XDG_DATA_HOME).toBe(xdgDataHome)
    expect(childWithHostVars.XDG_STATE_HOME).toBe(hostStateHome)

    const childUnset: Record<string, string> = {
      XDG_DATA_HOME: account.dataHome,
      XDG_STATE_HOME: account.stateHome,
      ORCA_DATA_ACCOUNT_DATA_HOME: account.dataHome,
      ORCA_DATA_ACCOUNT_STATE_HOME: account.stateHome,
      ORCA_DATA_ACCOUNT_ORIGINAL_ENV: JSON.stringify({
        XDG_DATA_HOME: null,
        XDG_STATE_HOME: null
      })
    }
    hookHandler!({ env: childUnset })
    expect(childUnset.XDG_DATA_HOME).toBeUndefined()
    expect(childUnset.XDG_STATE_HOME).toBeUndefined()

    const childUserOverride: Record<string, string> = {
      XDG_DATA_HOME: account.dataHome,
      XDG_STATE_HOME: '/custom/user/state',
      ORCA_DATA_ACCOUNT_DATA_HOME: account.dataHome,
      ORCA_DATA_ACCOUNT_STATE_HOME: account.stateHome,
      ORCA_DATA_ACCOUNT_ORIGINAL_ENV: offEnv.ORCA_DATA_ACCOUNT_ORIGINAL_ENV
    }
    hookHandler!({ env: childUserOverride })
    expect(childUserOverride.XDG_DATA_HOME).toBe(xdgDataHome)
    expect(childUserOverride.XDG_STATE_HOME).toBe('/custom/user/state')

    await dispose()
    expect(disposed).toBe(true)
  })

  it('works with terminal MCP servers in either order and with opencode v2 vs v1 binaries', async () => {
    seedManagedOpenCodeAccount()
    const hostFolder = join(root, 'mcp-host-list')
    await changeBotToolEntries(hostFolder, () => [
      {
        server: { name: 'plain', url: 'https://plain.example.test/mcp' },
        extras: { id: 'id-plain-001' }
      }
    ])
    const baseInline = JSON.stringify({ keep: true, plugin: ['file:///user/plugin'] })

    // Order 1: account-folders plugin first, MCP second.
    const pluginFirstEnv = await assembleOpenCode({
      settings: selected(),
      launchAgent: 'opencode2',
      launchCommand: 'opencode2 --standalone',
      isDaemonHostSpawn: true,
      env: { OPENCODE_CONFIG_CONTENT: baseInline }
    })
    await withTerminalMcpServers(
      {
        launchAgent: 'opencode2',
        command: 'opencode2 --standalone',
        env: pluginFirstEnv,
        envToDelete: [],
        shell: 'posix',
        cwd: tempHome,
        worktreeId: 'repo-1::/r',
        connectionId: undefined,
        isFreshLaunch: true,
        codexHome: null
      },
      { hostFolder }
    )
    const afterMcp = JSON.parse(pluginFirstEnv.OPENCODE_CONFIG_CONTENT)
    expect(afterMcp.keep).toBe(true)
    expect(afterMcp.plugin).toHaveLength(2)
    expect(afterMcp.plugin[0]).toBe('file:///user/plugin')
    expect(afterMcp.mcp.servers.plain.url).toBe('https://plain.example.test/mcp')

    // Order 2: MCP first, account-folders plugin second.
    const mcpFirstEnv: Record<string, string> = { OPENCODE_CONFIG_CONTENT: baseInline }
    await withTerminalMcpServers(
      {
        launchAgent: 'opencode2',
        command: 'opencode2 --standalone',
        env: mcpFirstEnv,
        envToDelete: [],
        shell: 'posix',
        cwd: tempHome,
        worktreeId: 'repo-1::/r',
        connectionId: undefined,
        isFreshLaunch: true,
        codexHome: null
      },
      { hostFolder }
    )
    const afterAssemble = await assembleOpenCode({
      settings: selected(),
      launchAgent: 'opencode2',
      launchCommand: 'opencode2 --standalone',
      isDaemonHostSpawn: false,
      env: mcpFirstEnv
    })
    const merged = JSON.parse(afterAssemble.OPENCODE_CONFIG_CONTENT)
    expect(merged.keep).toBe(true)
    expect(merged.plugin).toHaveLength(2)
    expect(merged.plugin[0]).toBe('file:///user/plugin')
    expect(merged.mcp.servers.plain.url).toBe('https://plain.example.test/mcp')

    if (process.platform === 'win32') {
      return
    }
    // Both daemon and in-process `opencode` rows attach for v2 binaries and skip v1 binaries.
    for (const [version, expectPlugin] of [
      ['opencode v2.7.0', true],
      ['1.19.6', false]
    ] as const) {
      const binDir = join(root, expectPlugin ? 'bin-v2' : 'bin-v1')
      const fakeOpenCode = writeFixture(join(binDir, 'opencode'), `#!/bin/sh\necho "${version}"\n`)
      chmodSync(fakeOpenCode, 0o755)
      const pathEnv = `${binDir}${delimiter}/usr/bin:/bin`
      for (const isDaemonHostSpawn of [true, false]) {
        const resultEnv = await assembleOpenCode({
          settings: selected(),
          launchAgent: 'opencode',
          launchCommand: 'opencode',
          isDaemonHostSpawn,
          env: { PATH: pathEnv, OPENCODE_CONFIG_CONTENT: baseInline }
        })
        const config = JSON.parse(resultEnv.OPENCODE_CONFIG_CONTENT ?? '{}')
        expect(config.plugin).toHaveLength(expectPlugin ? 2 : 1)
      }
    }
  })

  it('leaves OPENCODE_CONFIG_CONTENT unchanged for hooks on, system account, WSL, and SSH', async () => {
    seedManagedOpenCodeAccount()
    const inline = '{"keep":true}'

    const hooksOn = await assembleOpenCode({
      settings: selected('opencode2'),
      launchAgent: 'opencode2',
      launchCommand: 'opencode2 --standalone',
      isDaemonHostSpawn: true,
      env: { OPENCODE_CONFIG_CONTENT: inline }
    })
    expect(hooksOn.OPENCODE_CONFIG_CONTENT).toBe(inline)

    for (const isDaemonHostSpawn of [true, false]) {
      const systemAcct = await assembleOpenCode({
        settings: selected(),
        launchAgent: 'opencode2',
        launchCommand: 'opencode2 --standalone',
        isDaemonHostSpawn,
        env: {
          [MANAGED_DATA_ACCOUNT_RESUME_ENV]: SYSTEM_DATA_ACCOUNT_RESUME_ID,
          OPENCODE_CONFIG_CONTENT: inline
        }
      })
      expect(systemAcct.OPENCODE_CONFIG_CONTENT).toBe(inline)
    }

    const wslEnv = await assembleOpenCode({
      settings: selected(),
      launchAgent: 'opencode2',
      launchCommand: 'opencode2 --standalone',
      isDaemonHostSpawn: true,
      isWsl: true,
      env: { OPENCODE_CONFIG_CONTENT: inline }
    })
    expect(wslEnv.OPENCODE_CONFIG_CONTENT).toBe(inline)

    const sshEnv = await assembleOpenCode({
      settings: selected(),
      launchAgent: 'opencode2',
      launchCommand: 'opencode2 --standalone',
      isDaemonHostSpawn: false,
      connectionId: 'ssh-remote',
      env: { OPENCODE_CONFIG_CONTENT: inline }
    })
    expect(sshEnv.OPENCODE_CONFIG_CONTENT).toBe(inline)
  })
})
