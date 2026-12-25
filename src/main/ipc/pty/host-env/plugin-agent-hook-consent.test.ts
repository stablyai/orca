import { detectBareShellPluginAgentsOnPath } from '../../../agent-hooks/installation/bare-shell-plugin-agent-presence'
import type { IPty } from 'node-pty'
import * as localRuntime from '../../../providers/local-pty/local-pty-runtime-spawn'
import * as localSession from '../../../providers/local-pty/local-pty-session-activation'
import { createRuntimePtySpawnState } from '../runtime/spawn-state'
import { runPtySpawn } from '../spawn/spawn-operation'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import * as presence from '../../../agent-hooks/installation/local-agent-cli-presence'
import {
  preparingPlugins,
  type PluginPreparation,
  waitingPlugins
} from '../../../agent-hooks/installation/managed-agent-hook-status-report'
import { installManagedAgentHooks } from '../../../agent-hooks/installation/managed-agent-hook-controls'
import { reconcileStartupManagedAgentHooks } from '../../../agent-hooks/installation/managed-agent-hook-startup'
import {
  openCodeHookService,
  openCode2HookService
} from '../../../opencode/status-hooks/hook-service'
import type { AgentHookWriteTarget } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import { WslHookRelayManager } from '../../../agent-hooks/wsl-relay/wsl-hook-relay-manager'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { resolveOpenCodeConfigDirectory } from '../../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import {
  getDefaultPiAgentDir,
  piTitlebarExtensionService
} from '../../../pi/managed-extensions/titlebar-extension-service'
import { __resetShellStartupEnvCache } from '../../../pty/shell-startup/shell-startup-env'
import {
  afterAgentHookDecision,
  agentHookHostSettings,
  agentHookTransportEnabled,
  ptyHookSettings
} from '../../../agent-hooks/installation/agent-hook-host-settings'
import { refreshInstalledOpenCodeStatusPlugins } from '../../../opencode/status-hooks/opencode-status-plugin-startup-refresh'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import type { LocalPtyProviderOptions } from '../../../providers/local-pty/local-pty-provider-types'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { configureLocalPtyProvider } from '../provider/local-configure'
import { buildPtyHostEnv } from './assembly'
import { resolvePtySpawnHostEnv } from './spawn-host-env'
import type { BuildPtyHostEnvOptions } from './types'

const ISOLATED_ENV_KEYS =
  'HOME USERPROFILE HOMEDRIVE HOMEPATH SHELL PATH XDG_CONFIG_HOME XDG_DATA_HOME CODEX_HOME CLAUDE_CONFIG_DIR OPENCODE_CONFIG_DIR OPENCODE_DB OPENCODE_AUTH_CONTENT ORCA_OPENCODE_AGENT ORCA_OPENCODE_CONFIG_DIR ORCA_OPENCODE_SOURCE_CONFIG_DIR ORCA_OPENCODE_PLUGIN_API MIMOCODE_HOME MIMOCODE_CONFIG_DIR ORCA_MIMOCODE_HOME ORCA_MIMOCODE_SOURCE_HOME ORCA_MIMOCODE_CONFIG_DIR ORCA_MIMOCODE_SOURCE_CONFIG_DIR PI_CODING_AGENT_DIR ORCA_PI_SOURCE_AGENT_DIR ORCA_PI_CODING_AGENT_DIR ORCA_OMP_SOURCE_AGENT_DIR ORCA_OMP_CODING_AGENT_DIR ORCA_OMP_STATUS_EXTENSION PRIME_AGENT_CODING_AGENT_DIR ORCA_PRIME_AGENT_SOURCE_AGENT_DIR ORCA_PRIME_AGENT_STATUS_EXTENSION PI_CONFIG_DIR'.split(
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

  it('keeps bare WSL OMP status separate from a deselected host home', async () => {
    const settings = selected('pi')
    const agentsOnPath = new Set(['omp'] as const)
    for (const existing of [false, true]) {
      if (existing) {
        mkdirSync(ompDir, { recursive: true })
      }
      const local = await launch(settings, { agentsOnPath })
      if (existing) {
        expect(local.ORCA_OMP_STATUS_EXTENSION).toBe(
          join(ompDir, 'extensions', 'orca-agent-status.ts')
        )
      } else {
        expect(existsSync(assertInsideRoot(local.ORCA_OMP_STATUS_EXTENSION))).toBe(false)
      }
      const guest = await launch(settings, { isWsl: true, agentsOnPath })
      expect(existsSync(assertInsideRoot(guest.ORCA_OMP_STATUS_EXTENSION))).toBe(true)
      expect(existsSync(join(ompDir, 'extensions', 'orca-agent-status.ts'))).toBe(false)
      expect(existsSync(ompDir)).toBe(existing)
    }
  })

  it('projects automatic holds into WSL without exporting selection or undoing explicit off', async () => {
    const automatic: GlobalSettings = {
      ...selected(),
      agentStatusHooksEnabled: false,
      agentHookAdmission: { version: 3, phase: 'settled', autoOff: true }
    }
    const manual: GlobalSettings = {
      ...automatic,
      agentHookAdmission: { version: 3, phase: 'settled' }
    }
    for (const settings of [structuredClone(automatic), selected('pi')]) {
      const guest = agentHookHostSettings(settings, true)
      expect(guest.agentHookAdmission).toBeUndefined()
      expect(isAgentStatusHooksEnabledForAgent(guest, 'codex')).toBe(true)
      expect(isAgentStatusHooksEnabledForAgent(settings, 'codex')).toBe(false)
      expect(agentHookTransportEnabled(settings, 'win32')).toBe(true)
    }
    expect(agentHookTransportEnabled(automatic, 'linux')).toBe(false)
    expect(agentHookTransportEnabled(structuredClone(manual), 'win32')).toBe(false)
    const disabled: GlobalSettings = { ...automatic, disabledTuiAgents: ['codex'] }
    expect(isAgentStatusHooksEnabledForAgent(agentHookHostSettings(disabled, true), 'codex')).toBe(
      false
    )
    const saved = getDefaultSettings(tempHome)
    expect(agentHookHostSettings(saved, true)).toBe(saved)
    const guestOmp = await launch(automatic, {
      launchAgent: 'omp',
      launchCommand: 'omp',
      isWsl: true
    })
    expect(guestOmp.ORCA_OMP_STATUS_EXTENSION).toBeUndefined()
    expect(existsSync(join(ompDir, 'extensions', 'orca-agent-status.ts'))).toBe(false)
  })

  it('installs only selected status files in explicit and bare shells, retaining fresh OMP config', async () => {
    const status = (dir: string) => existsSync(join(dir, 'extensions', 'orca-agent-status.ts'))
    for (const dir of [piDir, ompDir, primeDir]) {
      mkdirSync(dir)
    }
    const bare = await launch(selected('pi'), { agentsOnPath: new Set(['pi', 'omp']) })
    expect([status(piDir), status(ompDir)]).toEqual([true, false])
    expect(bare.ORCA_OMP_STATUS_EXTENSION).toBe(join(ompDir, 'extensions', 'orca-agent-status.ts'))
    const omp = await launch(selected('pi'), { launchAgent: 'omp', launchCommand: 'omp' })
    expect(status(ompDir)).toBe(false)
    expect(existsSync(join(ompDir, 'extensions', 'orca-prefill.ts'))).toBe(false)
    expect(existsSync(join(ompDir, 'extensions', 'orca-titlebar-spinner.ts'))).toBe(false)
    assertInsideRoot(omp.ORCA_OMP_FRESH_CONFIG)
    await launch(selected('omp'), { launchAgent: 'omp', launchCommand: 'omp' })
    expect(status(ompDir)).toBe(true)
    await launch(selected('pi'), { launchAgent: 'prime-agent', launchCommand: 'prime-agent' })
    expect(status(primeDir)).toBe(false)
    await launch(selected('prime-agent'), {
      launchAgent: 'prime-agent',
      launchCommand: 'prime-agent'
    })
    expect(status(primeDir)).toBe(true)
  })

  it('restores inherited MiMo config until mimo-code itself is selected', async () => {
    const source = join(root, 'mimo')
    writeFixture(join(source, 'config.json'), '{}')
    const stale = join(userData, 'mimocode-hooks', 'config-overlays', 'stale')
    const opts = { launchAgent: 'mimo-code', launchCommand: 'mimo' } as const
    const denied = await launch(selected('opencode'), opts, {
      MIMOCODE_CONFIG_DIR: stale,
      ORCA_MIMOCODE_CONFIG_DIR: stale,
      ORCA_MIMOCODE_SOURCE_CONFIG_DIR: source
    })
    expect(denied.MIMOCODE_CONFIG_DIR).toBe(source)
    expect(denied.ORCA_MIMOCODE_CONFIG_DIR).toBeUndefined()
    const allowed = await launch(selected('mimo-code'), opts, { MIMOCODE_CONFIG_DIR: source })
    expect(
      existsSync(
        join(
          assertInsideRoot(allowed.ORCA_MIMOCODE_CONFIG_DIR),
          'plugins',
          'orca-mimocode-status.js'
        )
      )
    ).toBe(true)
  })

  it.each([false, true])(
    'defers startup refresh and isolates a broken first overlay (%s)',
    async (broken) => {
      const seed = (agent: string) =>
        writeFixture(
          join(userData, `${agent}-hooks`, 'shared', 'plugins', `orca-${agent}-status.js`),
          '// old ORCA_AGENT_HOOK_PORT'
        )
      const first = seed('opencode')
      const second = seed('opencode2')
      const files = () =>
        [first, second].map((file) => readFileSync(file, 'utf8') !== '// old ORCA_AGENT_HOOK_PORT')
      const waiting: GlobalSettings = {
        ...selected(),
        agentStatusHooksEnabled: false,
        agentHookAdmission: { version: 3, phase: 'waiting', autoOff: true }
      }
      const listeners = new Set<
        (updates: Partial<GlobalSettings>, settings: GlobalSettings) => void
      >()
      if (broken) {
        writeFixture(join(userData, 'opencode-config-overlays'), 'not a directory')
      }
      let current = waiting
      const refresh = afterAgentHookDecision(
        {
          getSettings: () => current,
          isWritesFrozen: () => false,
          onSettingsChanged(listener) {
            listeners.add(listener)
            return () => listeners.delete(listener)
          }
        },
        refreshInstalledOpenCodeStatusPlugins
      )
      expect(files()).toEqual([false, false])
      current = broken ? selected('opencode', 'opencode2') : selected('opencode2')
      for (const listener of listeners) {
        listener({ agentHookAdmission: current.agentHookAdmission }, current)
      }
      expect(files()).toEqual([false, false])
      await refresh
      expect(files()).toEqual([broken, true])
      if (broken) {
        return
      }
      for (const listener of listeners) {
        listener(selected('opencode'), selected('opencode'))
      }
      expect(files()).toEqual([false, true])
      seed('opencode2')
      const env = await launch(selected('opencode'), {
        agentsOnPath: new Set(['opencode', 'opencode2'])
      })
      expect(env.ORCA_OPENCODE_AGENT).toBe('opencode')
      expect(files()).toEqual([true, false])
    }
  )

  it('keeps Claude locations available across changes but respects a disabled agent', async () => {
    const enabled = selected('claude')
    const disabled = selected('pi')
    const plugin = async (before: GlobalSettings, after: GlobalSettings) => {
      let current = before
      const hooks = ptyHookSettings(() => current, false)
      current = after
      return (
        await launch(after, { launchAgent: 'claude', launchCommand: 'claude', ...hooks.options() })
      ).ORCA_CLAUDE_HOOK_PLUGIN_DIR
    }
    assertInsideRoot(await plugin(disabled, enabled))
    assertInsideRoot(await plugin(enabled, disabled))
    expect(await plugin(enabled, { ...disabled, disabledTuiAgents: ['claude'] })).toBeUndefined()
    assertInsideRoot(await plugin(enabled, enabled))
  })

  it('keeps a cached WSL agent view out of a Claude launch enabled after preparation', async () => {
    class GuestRelay extends WslHookRelayManager {
      override ensureForDistro() {
        return Promise.resolve()
      }
      override getClaudeAgentView() {
        return { pluginDir: '/guest/plugin', configDir: '/guest/config' }
      }
    }
    let current: GlobalSettings = { ...selected('pi'), disabledTuiAgents: ['claude'] }
    const prepare = () => ptyHookSettings(() => current, true)
    const launchGuest = async (hooks: ReturnType<typeof prepare>) =>
      (
        await launch(current, {
          isWsl: true,
          launchAgent: 'claude',
          launchCommand: 'claude',
          wslHookRelay: new GuestRelay(),
          claudeSideloadRefused: false,
          ...hooks.options()
        })
      ).ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR
    const hooks = prepare()
    expect(hooks.claudeEnabled).toBe(false)
    current = { ...current, disabledTuiAgents: [] }
    expect(await launchGuest(hooks)).toBeUndefined()
    expect(await launchGuest(prepare())).toBe('/guest/plugin')
  })

  it('catches up committed shells when plugin discovery outlives setup', async () => {
    let settings = waitingSettings()
    const source = join(root, 'custom')
    const own = writeFixture(plugin(source, 'opencode2'), 'user plugin')
    mkdirSync(piDir)
    const search = vi.spyOn(presence, 'detectLocalTuiAgentCliPresence')
    const open = async (id: string, env: Record<string, string>) => {
      const preparation: PluginPreparation = { files: {} }
      const result = await preparingPlugins.run(preparation, () =>
        resolvePtySpawnHostEnv({
          sessionId: id,
          env: { HOME: tempHome, XDG_CONFIG_HOME: xdgConfigHome, ...env },
          cwd: root,
          launchAgent: undefined,
          command: undefined,
          resumeProviderSession: undefined,
          shellOverride: undefined,
          expectedWslDistro: null,
          codexSelectionTarget: { runtime: 'host' },
          preAdopted: false,
          isDaemonHostSpawn: true,
          callerNamedSession: false,
          mintedSessionId: true,
          resumeOnSelectedAccount: false,
          emptySessionIdSkipsHostEnv: false,
          requestedAgentTeamsPath: undefined,
          provider: new LocalPtyProvider(),
          deps: { ...makeRuntimePtySpawnTestDeps(), getSettings: () => settings }
        })
      )
      preparation.publish?.(id)
      return result.env
    }
    const config = resolveOpenCodeConfigDirectory()
    const pi = join(piDir, 'extensions', 'orca-agent-status.ts')
    for (const outcome of ['failed', 'empty', 'found']) {
      settings = { ...waitingSettings(), agentCmdOverrides: { pi: join(root, outcome) } }
      const probe =
        Promise.withResolvers<Awaited<ReturnType<typeof presence.detectLocalTuiAgentCliPresence>>>()
      search.mockReturnValueOnce(probe.promise)
      const [first, second] = await Promise.all([
        open('first', {}),
        open('second', { OPENCODE_CONFIG_DIR: source })
      ])
      expect(second?.OPENCODE_CONFIG_DIR).toBe(source)
      expect(second?.ORCA_OPENCODE_CONFIG_DIR).toBeUndefined()
      const omp = assertInsideRoot(first?.ORCA_OMP_STATUS_EXTENSION)
      expect([pi, config].filter(existsSync)).toEqual([])
      if (outcome === 'failed') {
        expect(existsSync(omp)).toBe(false)
      }
      settings = selected(...pluginAgents)
      await installManagedAgentHooks(settings, { agents: pluginAgents })
      expect([pi, config].filter(existsSync)).toEqual([])
      expect(existsSync(omp)).toBe(true)
      const found = { state: 'found' as const, executablePath: process.execPath }
      if (outcome === 'failed') {
        probe.reject(new Error('unavailable'))
      } else {
        probe.resolve(outcome === 'found' ? { opencode2: found, pi: found, omp: found } : {})
      }
      await vi.waitFor(() => expect(waitingPlugins.size).toBe(0))
      if (outcome !== 'found') {
        expect([pi, config].filter(existsSync)).toEqual([])
        continue
      }
      expect([pi, plugin(config, 'opencode2')].every(existsSync)).toBe(true)
      expect([plugin(config), plugin(source)].filter(existsSync)).toEqual([])
      expect(readFileSync(own, 'utf8')).toBe('user plugin')
    }
  })

  it('places files at the waiting daemon and in-process terminal paths after Terminal', async () => {
    class FixtureProvider extends LocalPtyProvider {
      build?: LocalPtyProviderOptions['buildSpawnEnv']
      override configure(options: LocalPtyProviderOptions) {
        this.build = options.buildSpawnEnv
      }
    }
    const provider = new FixtureProvider()
    const previous = getLocalPtyProvider()
    let settings = waitingSettings()
    settings.agentDefaultEnv = {
      pi: { PI_CODING_AGENT_DIR: join(root, 'other-pi') },
      omp: { PI_CONFIG_DIR: '.other' }
    }
    await vi.waitFor(async () => {
      expect(await detectBareShellPluginAgentsOnPath(settings)).toEqual(new Set(pluginAgents))
    })
    const localSource = join(root, 'local')
    mkdirSync(localSource)
    let deniedPaths: string[] | undefined
    mkdirSync(join(root, 'other-pi'))
    mkdirSync(join(tempHome, '.other', 'agent'), { recursive: true })
    mkdirSync(ompDir)
    mkdirSync(piDir)
    const source = join(root, 'custom')
    mkdirSync(source)
    const baseSpawnArgs = {
      launchAgent: undefined,
      command: undefined,
      resumeProviderSession: undefined,
      env: { HOME: tempHome, XDG_CONFIG_HOME: xdgConfigHome, OPENCODE_CONFIG_DIR: source },
      cwd: root,
      shellOverride: undefined,
      expectedWslDistro: null,
      codexSelectionTarget: { runtime: 'host' as const },
      preAdopted: false,
      isDaemonHostSpawn: true,
      callerNamedSession: false,
      mintedSessionId: true,
      resumeOnSelectedAccount: false,
      emptySessionIdSkipsHostEnv: false,
      requestedAgentTeamsPath: undefined,
      provider,
      deps: { ...makeRuntimePtySpawnTestDeps(), getSettings: () => settings }
    }

    setLocalPtyProvider(provider)
    try {
      configureLocalPtyProvider({
        getSettings: () => settings,
        trustedTerminalHandleEnv: new Set()
      })
      for (const enabled of [false, true]) {
        const daemon = await resolvePtySpawnHostEnv({
          ...baseSpawnArgs,
          sessionId: enabled ? 'enabled' : 'denied'
        })
        const local = await provider.build?.(
          'in-process',
          { ...baseSpawnArgs.env, OPENCODE_CONFIG_DIR: localSource },
          { antigravityAccountPrepared: true }
        )
        expect([daemon.env?.ORCA_OPENCODE_AGENT, local?.ORCA_OPENCODE_AGENT]).toEqual([
          'opencode',
          'opencode'
        ])
        expect(local?.ORCA_OPENCODE_CONFIG_DIR).not.toBe(daemon.env?.ORCA_OPENCODE_CONFIG_DIR)
        const paths = [daemon.env, local].flatMap((env) => [
          plugin(assertInsideRoot(env?.ORCA_OPENCODE_CONFIG_DIR)),
          assertInsideRoot(env?.ORCA_OMP_STATUS_EXTENSION),
          join(assertInsideRoot(env?.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR), 'hooks', 'hooks.json'),
          join(
            assertInsideRoot(env?.ORCA_PI_SOURCE_AGENT_DIR),
            'extensions',
            'orca-agent-status.ts'
          )
        ])
        expect(paths.filter(existsSync)).toEqual(enabled ? paths : [])
        if (enabled) {
          expect(paths).toEqual(deniedPaths)
        } else {
          deniedPaths = paths
          settings = {
            ...selected(...pluginAgents, 'claude'),
            agentDefaultEnv: settings.agentDefaultEnv,
            agentCmdOverrides: settings.agentCmdOverrides
          }
          await installManagedAgentHooks(settings, { agents: pluginAgents })
          await getClaudeAgentViewService(userData).reconcile(settings)
          expect(paths.filter(existsSync)).toEqual(paths)
          expect(existsSync(join(root, 'other-pi', 'extensions'))).toBe(false)
          expect(existsSync(join(tempHome, '.other', 'agent', 'extensions'))).toBe(false)
        }
      }
    } finally {
      setLocalPtyProvider(previous)
    }
  })

  it('leaves Chat untouched until the user enables one agent', async () => {
    const settings = waitingSettings()
    const source = join(root, 'custom')
    const name = '.orca-opencode-overlay-manifest.json'
    const saved = writeFixture(join(source, name), '{"user":"mine"}')
    const env = await launch(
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
      const env = await launch(waitingSettings(), { agentsOnPath: new Set(['pi', 'omp']) })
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
        await launch(settings, { launchAgent })
      }
      verify()
    }
  )

  it('keeps legacy and explicit-off terminal environments free of deferred paths', async () => {
    const source = join(root, 'custom')
    mkdirSync(source)
    const shell = async (settings: GlobalSettings) =>
      await launch(
        settings,
        { agentsOnPath: new Set(pluginAgents) },
        { OPENCODE_CONFIG_DIR: source }
      )
    const saved = getDefaultSettings(tempHome)
    const explicit = { ...selected(), agentStatusHooksEnabled: false }
    vi.stubEnv('XDG_STATE_HOME', join(root, 'state'))
    const cli = process.platform === 'win32' ? 'ORCA_WINDOWS_CLI_PATH_PREFIX' : 'ORCA_CLI_BIN_DIR'
    const common = `HOME OPENCODE_CONFIG_DIR ORCA_CLI_COMMAND ORCA_OMP_FRESH_CONFIG ORCA_USER_DATA_PATH PATH XDG_DATA_HOME XDG_STATE_HOME ${cli}`
    const keys = (env: Record<string, string>) =>
      Object.keys(env)
        .map((key) => key.toUpperCase())
        .sort()
    for (const settings of [{ ...saved, agentStatusHooksEnabled: false }, explicit]) {
      expect(keys(await shell(settings))).toEqual(`${common} PI_CODING_AGENT_DIR`.split(' ').sort())
    }
    const env = await shell(saved)
    const enabled =
      'ORCA_CLAUDE_HOOK_PLUGIN_DIR ORCA_OMP_STATUS_EXTENSION ORCA_OPENCODE_AGENT ORCA_OPENCODE_CONFIG_DIR ORCA_OPENCODE_SOURCE_CONFIG_DIR'
    expect(keys(env)).toEqual(`${common} ${enabled}`.split(' ').sort())
    expect(existsSync(assertInsideRoot(env.ORCA_OMP_STATUS_EXTENSION))).toBe(true)
    expect(existsSync(plugin(assertInsideRoot(env.ORCA_OPENCODE_CONFIG_DIR)))).toBe(true)
  })

  it.each(
    ['local', 'daemon'].flatMap((host) =>
      ['before', 'during', 'after', 'failed', 'cancelled'].map((timing) => ({ host, timing }))
    )
  )('honors a choice $timing $host startup', async ({ host, timing }) => {
    const config = join(root, host)
    let settings = waitingSettings()
    const getSettings = () => settings
    const choose = async () => {
      settings = selected('opencode')
      await installManagedAgentHooks(settings, { agents: ['opencode'] })
    }
    const abort = timing === 'cancelled'
    const rejected = abort || timing === 'failed'
    const winner = join(root, 'winner')
    if (rejected && host === 'daemon') {
      openCodeHookService.buildPtyEnv(host, undefined, winner, 'waiting')
    }
    const prepare = async (id: string) => {
      const allowed = ptyHookSettings(getSettings, false).options().allowLocalHook
      openCodeHookService.buildPtyEnv(
        id,
        undefined,
        config,
        allowed?.('opencode') ? 'managed' : 'waiting'
      )
      expect(existsSync(plugin(config))).toBe(timing === 'before')
      if (timing === 'failed') {
        throw new Error('failed')
      }
      if (abort && host === 'daemon') {
        throw new DOMException('cancelled', 'AbortError')
      }
      if (timing === 'during') {
        await choose()
        expect(existsSync(plugin(config))).toBe(false)
      }
    }
    if (timing === 'before') {
      await choose()
    }
    const args = { cols: 80, rows: 24, cwd: root, prevalidatedCwd: root }
    let start: Promise<unknown>
    if (host === 'local') {
      const provider = new LocalPtyProvider()
      provider.configure({
        buildSpawnEnv: async (id, env) => {
          await prepare(id)
          return env
        }
      })
      vi.spyOn(localRuntime, 'loadLocalPtyRuntimeSpawn').mockResolvedValue(({ shellPath }) => ({
        shellPath,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: activation is stubbed, only the pid is read.
        process: { pid: 0 } as IPty
      }))
      vi.spyOn(localSession, 'activateLocalPtySession').mockImplementation(({ id }) => ({ id }))
      start = provider.spawn({ ...args, signal: abort ? AbortSignal.abort() : undefined })
    } else {
      const state = createRuntimePtySpawnState(
        { ...makeRuntimePtySpawnTestDeps(), getSettings },
        args
      )
      vi.spyOn(state.provider, 'spawn').mockResolvedValue({ id: host })
      start = runPtySpawn({
        state,
        prepare: () => prepare(host),
        facts: () => ({ sessionId: host, paneKey: null }),
        commit: async () => ({ kind: 'committed', result: state.result })
      })
    }
    if (rejected) {
      await expect(start).rejects.toThrow(
        abort && host === 'local' ? 'client_disconnected' : timing
      )
      expect(waitingPlugins.size).toBe(host === 'daemon' ? 1 : 0)
      await choose()
      expect(existsSync(plugin(config))).toBe(false)
      expect(existsSync(plugin(winner))).toBe(host === 'daemon')
      expect(waitingPlugins.size).toBe(0)
      return
    }
    await start
    if (timing === 'after') {
      expect(existsSync(plugin(config))).toBe(false)
      await choose()
    }
    await vi.waitFor(() => expect(existsSync(plugin(config))).toBe(true))
  })

  it.each(['opencode', 'pi'] as const)(
    'keeps an unavailable %s folder for the next switch-on',
    async (agent) => {
      const dir = join(root, 'source')
      mkdirSync(dir)
      if (agent === 'opencode') {
        openCodeHookService.buildPtyEnv('pane', dir, undefined, 'waiting')
      } else {
        piTitlebarExtensionService.buildPtyEnv('pane', dir, 'pi', {
          waiting: true,
          cliOnPath: true
        })
      }
      const target = waitingPlugins.get('pane')![agent]!.path
      const file =
        agent === 'pi' ? join(target, 'extensions', 'orca-agent-status.ts') : plugin(target)
      const install = () => installManagedAgentHooks(selected(agent), { agents: [agent] })
      const offline = join(root, 'offline')
      renameSync(dir, offline)
      expect(await install()).toEqual([])
      expect(existsSync(dir)).toBe(false)
      expect(existsSync(file)).toBe(false)
      renameSync(offline, dir)
      expect(await install()).toMatchObject([{ agent, state: 'installed' }])
      expect(existsSync(file)).toBe(true)
      expect(waitingPlugins.has('pane')).toBe(false)
    }
  )
})
