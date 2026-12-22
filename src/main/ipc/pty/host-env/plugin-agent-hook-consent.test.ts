import {
  startAgentHookBirthProof,
  pendingAgentHookBirthProof
} from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { createCodexRuntimeHomeLaunchPreparation } from '../../../codex/configuration/homes/codex-runtime-home-launch-preparation'
import {
  applyAgentStatusHooksEnabled,
  installManagedAgentHooks
} from '../../../agent-hooks/installation/managed-agent-hook-controls'
import { reconcileStartupManagedAgentHooks } from '../../../agent-hooks/installation/managed-agent-hook-startup'
import {
  openCodeHookService,
  openCode2HookService,
  waitingOpenCodePtys
} from '../../../opencode/status-hooks/hook-service'
import { clearProviderPtyState } from '../provider/state-cleanup'
import { sweepOrphanedOpenCodeDirs } from '../../../opencode/status-hooks/overlay-dir-gc'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { buildBody, PANE } from '../../../agent-hooks/server/testing/server.test-fixtures'
import type { AgentHookWriteTarget } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import { WslHookRelayManager } from '../../../agent-hooks/wsl-relay/wsl-hook-relay-manager'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  readdirSync,
  renameSync,
  symlinkSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
import { getDefaultPiAgentDir } from '../../../pi/managed-extensions/titlebar-extension-service'
import { __resetShellStartupEnvCache } from '../../../pty/shell-startup/shell-startup-env'
import {
  afterAgentHookDecision,
  applyHookSettings,
  hookServerSettings,
  agentHookHostSettings,
  agentHookTransportEnabled,
  ptyHookSettings
} from '../../../agent-hooks/installation/agent-hook-host-settings'
import { refreshInstalledOpenCodeStatusPlugins } from '../../../opencode/status-hooks/opencode-status-plugin-startup-refresh'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import type { LocalPtyProviderOptions } from '../../../providers/local-pty/local-pty-provider-types'
import { getLocalPtyProvider, setLocalPtyProvider } from '../provider/registry'
import { configureLocalPtyProvider } from '../provider/local-configure'
import { buildPtyHostEnv } from './assembly'
import { resolvePtySpawnHostEnv } from './spawn-host-env'
import type { BuildPtyHostEnvOptions } from './types'

const ISOLATED_ENV_KEYS =
  'HOME USERPROFILE HOMEDRIVE HOMEPATH SHELL PATH XDG_CONFIG_HOME XDG_DATA_HOME CODEX_HOME CLAUDE_CONFIG_DIR OPENCODE_CONFIG_DIR ORCA_OPENCODE_AGENT ORCA_OPENCODE_CONFIG_DIR ORCA_OPENCODE_SOURCE_CONFIG_DIR ORCA_OPENCODE_PLUGIN_API MIMOCODE_HOME MIMOCODE_CONFIG_DIR ORCA_MIMOCODE_HOME ORCA_MIMOCODE_SOURCE_HOME ORCA_MIMOCODE_CONFIG_DIR ORCA_MIMOCODE_SOURCE_CONFIG_DIR PI_CODING_AGENT_DIR ORCA_PI_SOURCE_AGENT_DIR ORCA_PI_CODING_AGENT_DIR ORCA_OMP_SOURCE_AGENT_DIR ORCA_OMP_CODING_AGENT_DIR ORCA_OMP_STATUS_EXTENSION PRIME_AGENT_CODING_AGENT_DIR ORCA_PRIME_AGENT_SOURCE_AGENT_DIR ORCA_PRIME_AGENT_STATUS_EXTENSION PI_CONFIG_DIR'.split(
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
    waitingOpenCodePtys.clear()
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
    env: Record<string, string> = {},
    id = 'plugin-test'
  ) {
    return buildPtyHostEnv(
      id,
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
      agentCmdOverrides: Object.fromEntries(pluginAgents.map((agent) => [agent, process.execPath]))
    }
  }

  function shell(settings: GlobalSettings, agent: 'opencode' | 'opencode2' = 'opencode') {
    const source = join(root, 'custom')
    mkdirSync(source, { recursive: true })
    return launch(
      settings,
      { agentsOnPath: new Set([agent, 'pi', 'omp']) },
      { OPENCODE_CONFIG_DIR: source },
      `shell-${agent}`
    )
  }

  const plugin = (dir: string, agent = 'opencode') =>
    join(dir, 'plugins', `orca-${agent}-status.js`)

  it('connects the first shell without preparing agents and admits events only after CLI selection', async () => {
    const off = { ...getDefaultSettings(tempHome), agentStatusHooksEnabled: false }
    const waiting: GlobalSettings = {
      ...off,
      agentHookAdmission: { version: 3, phase: 'waiting', autoOff: true }
    }
    await agentHookServer.start({
      ...hookServerSettings(waiting, () => null),
      userDataPath: userData
    })
    try {
      const settings = waitingSettings()
      const env = shell(settings)
      const overlay = assertInsideRoot(env.ORCA_OPENCODE_CONFIG_DIR)
      const source = join(root, 'custom')
      const marker = writeFixture(join(source, 'mine.txt'), 'unchanged')
      expect(env.ORCA_AGENT_HOOK_ENDPOINT).toBe(agentHookServer.endpointFilePath)
      expect(env.ORCA_AGENT_HOOK_TOKEN).toBeTruthy()
      expect(existsSync(assertInsideRoot(env.ORCA_CLAUDE_HOOK_PLUGIN_DIR))).toBe(false)
      expect(existsSync(assertInsideRoot(env.ORCA_OMP_STATUS_EXTENSION))).toBe(false)
      expect(existsSync(plugin(overlay))).toBe(false)
      expect([piDir, ompDir].some((dir) => existsSync(dir))).toBe(false)
      const post = async () => {
        await fetch(`http://127.0.0.1:${env.ORCA_AGENT_HOOK_PORT}/hook/claude`, {
          method: 'POST',
          headers: {
            'X-Orca-Agent-Hook-Token': env.ORCA_AGENT_HOOK_TOKEN,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(
            buildBody({ hook_event_name: 'SessionStart', session_id: 'first', source: 'startup' })
          )
        })
        return agentHookServer.getStatusSnapshotForPane(PANE)
      }
      expect(await post()).toEqual([])
      applyHookSettings(agentHookServer, {
        ...off,
        agentHookAdmission: { version: 3, phase: 'settled', autoOff: true }
      })
      expect(await post()).toEqual([])
      const chat: GlobalSettings = {
        ...settings,
        agentHookAdmission: { version: 3, phase: 'settled', autoOff: true }
      }
      const startup = (state: GlobalSettings) =>
        reconcileStartupManagedAgentHooks({
          getSettings: () => state,
          isQuitting: () => false,
          shouldHydrateShellPath: false
        })
      await startup(chat)
      expect(shell(chat).ORCA_OPENCODE_CONFIG_DIR).toBe(overlay)
      expect(readdirSync(join(overlay, 'plugins'))).toEqual([])
      expect(readdirSync(source)).toEqual(['mine.txt'])
      expect(readFileSync(marker, 'utf8')).toBe('unchanged')
      await startup({ ...selected('opencode'), agentCmdOverrides: settings.agentCmdOverrides })
      expect(existsSync(plugin(overlay))).toBe(true)
      expect(existsSync(plugin(resolveOpenCodeConfigDirectory(), 'opencode2'))).toBe(false)
      expect(existsSync(env.ORCA_OMP_STATUS_EXTENSION)).toBe(false)
      applyHookSettings(agentHookServer, selected('claude'))
      expect(await post()).toHaveLength(1)
      const saved = launch(off, {}, { ...env })
      expect(saved.ORCA_AGENT_HOOK_ENDPOINT).toBeUndefined()
      expect(saved.ORCA_AGENT_HOOK_TOKEN).toBeUndefined()
    } finally {
      agentHookServer.stop()
    }
  })

  it('keeps bare WSL OMP status separate from a deselected host home', () => {
    const settings = selected('pi')
    const agentsOnPath = new Set(['omp'] as const)
    for (const existing of [false, true]) {
      if (existing) {
        mkdirSync(ompDir, { recursive: true })
      }
      const local = launch(settings, { agentsOnPath })
      if (existing) {
        expect(local.ORCA_OMP_STATUS_EXTENSION).toBe(
          join(ompDir, 'extensions', 'orca-agent-status.ts')
        )
      } else {
        expect(existsSync(assertInsideRoot(local.ORCA_OMP_STATUS_EXTENSION))).toBe(false)
      }
      const guest = launch(settings, { isWsl: true, agentsOnPath })
      expect(existsSync(assertInsideRoot(guest.ORCA_OMP_STATUS_EXTENSION))).toBe(true)
      expect(existsSync(join(ompDir, 'extensions', 'orca-agent-status.ts'))).toBe(false)
      expect(existsSync(ompDir)).toBe(existing)
    }
  })

  it('projects automatic holds into WSL without exporting selection or undoing explicit off', () => {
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
    const guestOmp = launch(automatic, { launchAgent: 'omp', launchCommand: 'omp', isWsl: true })
    expect(guestOmp.ORCA_OMP_STATUS_EXTENSION).toBeUndefined()
    expect(existsSync(join(ompDir, 'extensions', 'orca-agent-status.ts'))).toBe(false)
  })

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

  it('restores inherited MiMo config until mimo-code itself is selected', () => {
    const source = join(root, 'mimo')
    writeFixture(join(source, 'config.json'), '{}')
    const stale = join(userData, 'mimocode-hooks', 'config-overlays', 'stale')
    const opts = { launchAgent: 'mimo-code', launchCommand: 'mimo' } as const
    const denied = launch(selected('opencode'), opts, {
      MIMOCODE_CONFIG_DIR: stale,
      ORCA_MIMOCODE_CONFIG_DIR: stale,
      ORCA_MIMOCODE_SOURCE_CONFIG_DIR: source
    })
    expect(denied.MIMOCODE_CONFIG_DIR).toBe(source)
    expect(denied.ORCA_MIMOCODE_CONFIG_DIR).toBeUndefined()
    const allowed = launch(selected('mimo-code'), opts, { MIMOCODE_CONFIG_DIR: source })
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
      const env = launch(selected('opencode'), { agentsOnPath: new Set(['opencode', 'opencode2']) })
      expect(env.ORCA_OPENCODE_AGENT).toBe('opencode')
      expect(files()).toEqual([true, false])
    }
  )

  it('keeps Claude locations available across changes but respects a disabled agent', () => {
    const enabled = selected('claude')
    const disabled = selected('pi')
    const plugin = (before: GlobalSettings, after: GlobalSettings) => {
      let current = before
      const hooks = ptyHookSettings(() => current, false)
      current = after
      return launch(after, { launchAgent: 'claude', launchCommand: 'claude', ...hooks.options() })
        .ORCA_CLAUDE_HOOK_PLUGIN_DIR
    }
    assertInsideRoot(plugin(disabled, enabled))
    assertInsideRoot(plugin(enabled, disabled))
    expect(plugin(enabled, { ...disabled, disabledTuiAgents: ['claude'] })).toBeUndefined()
    assertInsideRoot(plugin(enabled, enabled))
  })

  it('keeps a cached WSL agent view out of a Claude launch enabled after preparation', () => {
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
    const launchGuest = (hooks: ReturnType<typeof prepare>) =>
      launch(current, {
        isWsl: true,
        launchAgent: 'claude',
        launchCommand: 'claude',
        wslHookRelay: new GuestRelay(),
        claudeSideloadRefused: false,
        ...hooks.options()
      }).ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR
    const hooks = prepare()
    expect(hooks.claudeEnabled).toBe(false)
    current = { ...current, disabledTuiAgents: [] }
    expect(launchGuest(hooks)).toBeUndefined()
    expect(launchGuest(prepare())).toBe('/guest/plugin')
  })

  it('updates older marked plugins in default and custom locations without an error', async () => {
    const settings = selected(...pluginAgents)
    const options = { agents: pluginAgents, skipCliCheck: true }
    const files: string[] = []
    for (const agent of ['opencode', 'opencode2'] as const) {
      const service = agent === 'opencode' ? openCodeHookService : openCode2HookService
      service.buildPtyEnv(agent, undefined, resolveOpenCodeConfigDirectory(), 'waiting')
      const copy = assertInsideRoot(shell(waitingSettings(), agent).ORCA_OPENCODE_CONFIG_DIR)
      for (const dir of [resolveOpenCodeConfigDirectory(), copy]) {
        for (const path of [
          plugin(dir, agent),
          join(dir, 'plugins', `orca-${agent}-status-tui`, 'tui.js')
        ]) {
          files.push(writeFixture(path, '// older ORCA_AGENT_HOOK_PORT'))
        }
      }
    }
    for (const defaults of [false, true]) {
      if (defaults) {
        for (const key of [
          'ORCA_PI_SOURCE_AGENT_DIR',
          'PI_CODING_AGENT_DIR',
          'ORCA_OMP_SOURCE_AGENT_DIR'
        ]) {
          vi.stubEnv(key, undefined)
        }
      }
      for (const agent of ['pi', 'omp'] as const) {
        const dir = defaults
          ? getDefaultPiAgentDir(agent, undefined)
          : agent === 'pi'
            ? piDir
            : ompDir
        files.push(
          writeFixture(
            join(dir, 'extensions', 'orca-agent-status.ts'),
            '// older @orca-managed-pi-extension'
          )
        )
      }
      const results = await installManagedAgentHooks(settings, options)
      expect(results.map((result) => result.state)).toEqual([
        'installed',
        'installed',
        'installed',
        'installed'
      ])
      for (const path of files) {
        expect(readFileSync(path, 'utf8')).not.toContain('// older')
      }
    }
  })

  it.each(['default', 'custom', 'both', 'closed', 'missing', 'unreadable', 'withdrawn'])(
    'prepares only the open folders at the choice (%s)',
    async (scenario) => {
      const config = resolveOpenCodeConfigDirectory()
      const link = join(root, 'link')
      symlinkSync(tempHome, link, 'junction')
      const source = join(link, 'custom')
      if (scenario !== 'missing') {
        mkdirSync(source)
      }
      const service = scenario === 'closed' ? openCode2HookService : openCodeHookService
      const useDefault = ['default', 'both', 'unreadable'].includes(scenario)
      if (useDefault) {
        service.buildPtyEnv('default', undefined, config, 'waiting')
      }
      const copy =
        scenario !== 'default'
          ? service.buildPtyEnv('custom', source, config, 'waiting').OPENCODE_CONFIG_DIR
          : source
      if (scenario === 'closed') {
        clearProviderPtyState('custom')
        expect(waitingOpenCodePtys.has('custom')).toBe(false)
      }
      if (scenario === 'unreadable') {
        renameSync(source, join(root, 'gone'))
        writeFileSync(source, 'not a directory')
      }
      const install = (allowed: boolean) =>
        installManagedAgentHooks(selected('opencode'), {
          agents: ['opencode'],
          skipCliCheck: true,
          shouldContinue: () => allowed
        })
      const results = await install(scenario !== 'withdrawn')
      expect(existsSync(plugin(config))).toBe(useDefault)
      expect(existsSync(plugin(copy))).toBe(['custom', 'both'].includes(scenario))
      expect(existsSync(plugin(source))).toBe(false)
      if (scenario === 'missing') {
        expect(existsSync(source)).toBe(false)
      }
      if (scenario === 'unreadable') {
        expect(results).toMatchObject([{ state: 'error', failureKind: 'write' }])
      }
      if (scenario === 'withdrawn') {
        await install(true)
        expect(existsSync(plugin(copy))).toBe(true)
      }
      if (useDefault) {
        renameSync(plugin(config), join(root, 'removed'))
        await install(true)
        expect(existsSync(plugin(config))).toBe(false)
      }
    }
  )

  it.each(['home', 'user', 'absent'])(
    'advertises the OMP file installed at the choice (%s)',
    async (scenario) => {
      const status = join(ompDir, 'extensions', 'orca-agent-status.ts')
      if (scenario !== 'absent') {
        mkdirSync(ompDir)
      }
      if (scenario === 'user') {
        writeFixture(status, 'mine')
      }
      mkdirSync(piDir)
      const env = launch(
        waitingSettings(),
        { agentsOnPath: new Set(['omp', 'pi']) },
        {
          PI_CODING_AGENT_DIR: piDir,
          ORCA_OMP_SOURCE_AGENT_DIR: ompDir
        }
      )
      expect([env.PI_CODING_AGENT_DIR, env.ORCA_PI_SOURCE_AGENT_DIR]).toEqual([piDir, piDir])
      const path = assertInsideRoot(env.ORCA_OMP_STATUS_EXTENSION)
      expect(env.ORCA_OMP_SOURCE_AGENT_DIR).toBe(scenario === 'absent' ? undefined : ompDir)
      expect(path).toBe(
        scenario === 'home'
          ? status
          : join(userData, 'omp-managed-status-extension', 'orca-agent-status.ts')
      )
      expect(existsSync(path)).toBe(false)
      await installManagedAgentHooks(selected('omp'), { agents: ['omp'], skipCliCheck: true })
      expect(readFileSync(path, 'utf8')).toContain('@orca-managed-pi-extension')
      if (scenario === 'user') {
        expect(readFileSync(status, 'utf8')).toBe('mine')
      }
    }
  )

  it('preserves user files at every plugin destination and reports each conflict', async () => {
    const config = resolveOpenCodeConfigDirectory()
    const files = [
      plugin(config),
      plugin(config, 'opencode2'),
      ...[piDir, ompDir].map((dir) => join(dir, 'extensions', 'orca-agent-status.ts'))
    ]
    const mine = '// user plugin'
    for (const file of files) {
      writeFixture(file, mine)
    }
    const settings = selected(...pluginAgents)
    const options = { agents: pluginAgents, skipCliCheck: true }
    openCodeHookService.buildPtyEnv('default', undefined, config, 'waiting')
    openCode2HookService.buildPtyEnv('default2', undefined, config, 'waiting')
    refreshInstalledOpenCodeStatusPlugins(settings)
    for (const agent of ['opencode', 'opencode2'] as const) {
      launch(settings, { launchAgent: agent })
    }
    const result = await installManagedAgentHooks(
      { ...settings, agentCmdOverrides: waitingSettings().agentCmdOverrides },
      options
    )
    for (const agent of ['opencode', 'opencode2'] as const) {
      launch(settings, { agentsOnPath: new Set([agent]) })
    }
    expect(files.map((file) => readFileSync(file, 'utf8') === mine)).toEqual([
      true,
      true,
      true,
      true
    ])
    expect(result.map((r) => [r.agent, r.state, r.configPath, r.errorCode])).toEqual(
      pluginAgents.map((agent, i) => [agent, 'error', files[i], 'EEXIST'])
    )
    expect(shell(waitingSettings()).ORCA_OMP_STATUS_EXTENSION).not.toBe(files[3])
    for (const agent of ['opencode', 'opencode2']) {
      renameSync(plugin(config, agent), join(root, agent))
      const dir = join(config, 'plugins', `orca-${agent}-status-tui`)
      writeFixture(join(dir, 'tui.js'), mine)
    }
    await installManagedAgentHooks(settings, options)
    for (const agent of ['opencode', 'opencode2']) {
      expect(
        readFileSync(join(config, 'plugins', `orca-${agent}-status-tui`, 'tui.js'), 'utf8')
      ).toBe(mine)
    }
  })

  it('never mirrors the reserved manifest from a custom config', () => {
    const name = '.orca-opencode-overlay-manifest.json'
    const saved = writeFixture(join(root, 'custom', name), '{"user":"mine"}')
    const overlay = assertInsideRoot(shell(waitingSettings()).ORCA_OPENCODE_CONFIG_DIR)
    expect(readFileSync(saved, 'utf8')).toBe('{"user":"mine"}')
    expect(JSON.parse(readFileSync(join(overlay, name), 'utf8')).topLevelEntries).toEqual([])
  })

  it('selects one reporter while waiting and honors OpenCode 2 when selected', async () => {
    const opts = { agentsOnPath: new Set(['opencode', 'opencode2'] as const) }
    const waiting = launch(waitingSettings(), opts)
    const chosen = selected('opencode2')
    await installManagedAgentHooks(
      { ...chosen, agentCmdOverrides: waitingSettings().agentCmdOverrides },
      { agents: ['opencode2'] }
    )
    expect(existsSync(plugin(resolveOpenCodeConfigDirectory(), 'opencode2'))).toBe(false)
    expect(launch(chosen, opts).ORCA_OPENCODE_AGENT).toBe('opencode2')
    expect(existsSync(plugin(resolveOpenCodeConfigDirectory(), 'opencode2'))).toBe(true)
    expect(waiting.ORCA_OPENCODE_AGENT).toBe('opencode')
    expect(launch(selected('opencode', 'opencode2'), opts).ORCA_OPENCODE_AGENT).toBe('opencode')
  })

  it('installs the advertised OMP fallback without a detected command', async () => {
    const env = launch(waitingSettings(), { agentsOnPath: new Set() })
    const path = assertInsideRoot(env.ORCA_OMP_STATUS_EXTENSION)
    await installManagedAgentHooks(selected('omp'), { agents: ['omp'] })
    expect(existsSync(path)).toBe(true)
  })

  it('leaves plugin files and user preferences intact on switch-off', async () => {
    const settings = {
      ...selected(...pluginAgents),
      agentCmdOverrides: waitingSettings().agentCmdOverrides
    }
    const one = shell(waitingSettings()),
      two = shell(waitingSettings(), 'opencode2')
    mkdirSync(piDir)
    const saved = writeFixture(
      join(assertInsideRoot(two.ORCA_OPENCODE_CONFIG_DIR), 'cli.json'),
      '{"theme":"light"}'
    )
    const mine = writeFixture(join(piDir, 'extensions', 'orca-agent-status.ts'), 'mine')
    await installManagedAgentHooks(settings, { agents: pluginAgents })
    const first = plugin(one.ORCA_OPENCODE_CONFIG_DIR)
    const second = plugin(two.ORCA_OPENCODE_CONFIG_DIR, 'opencode2')
    const files = [first, second, one.ORCA_OMP_STATUS_EXTENSION]
    expect(files.map(existsSync)).toEqual([true, true, true])
    await applyAgentStatusHooksEnabled(false, { ...settings, agentStatusHooksEnabled: false })
    expect(files.map(existsSync)).toEqual([true, true, true])
    expect(readFileSync(mine, 'utf8')).toBe('mine')
    expect(readFileSync(saved, 'utf8')).toBe('{"theme":"light"}')
  })

  it('preserves saved preferences in a plugin-free copy when the source is offline', async () => {
    const dir = assertInsideRoot(shell(waitingSettings(), 'opencode2').ORCA_OPENCODE_CONFIG_DIR)
    const preferences = writeFixture(join(dir, 'cli.json'), '{"theme":"dark"}')
    renameSync(join(root, 'custom'), join(root, 'gone'))
    await installManagedAgentHooks(
      { ...selected('opencode2'), agentCmdOverrides: waitingSettings().agentCmdOverrides },
      { agents: ['opencode2'] }
    )
    expect(existsSync(plugin(dir, 'opencode2'))).toBe(false)
    const result = await sweepOrphanedOpenCodeDirs({
      overlayRoot: dirname(dir),
      pluginFileName: 'orca-opencode2-status.js',
      referencedConfigDirs: new Set(),
      readLivePtyIds: async () => [],
      now: Date.UTC(2100, 0, 1)
    })
    expect(result.removed).toBe(0)
    expect(readFileSync(preferences, 'utf8')).toBe('{"theme":"dark"}')
  })

  it('keeps legacy and explicit-off terminal environments free of deferred paths', () => {
    const saved = getDefaultSettings(tempHome)
    const explicit = { ...selected(), agentStatusHooksEnabled: false }
    for (const settings of [{ ...saved, agentStatusHooksEnabled: false }, explicit]) {
      const env = shell(settings)
      expect([
        env.ORCA_CLAUDE_HOOK_PLUGIN_DIR,
        env.ORCA_OMP_STATUS_EXTENSION,
        env.ORCA_OPENCODE_CONFIG_DIR
      ]).toEqual([undefined, undefined, undefined])
    }
    const env = shell(saved)
    expect(existsSync(assertInsideRoot(env.ORCA_OMP_STATUS_EXTENSION))).toBe(true)
    expect(existsSync(plugin(assertInsideRoot(env.ORCA_OPENCODE_CONFIG_DIR)))).toBe(true)
  })

  function plainShellArgs(provider: LocalPtyProvider, settings: GlobalSettings, source: string) {
    return {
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
  }

  it('prepares a plain shell with hook locations while the profile check is pending', async () => {
    const settings = getDefaultSettings(tempHome)
    const args = plainShellArgs(new LocalPtyProvider(), settings, join(root, 'custom'))
    const footprint = Promise.withResolvers<'unknown'>()
    const proof = startAgentHookBirthProof(
      { profileBornThisLoad: true, updateSettingsAndFlush: async () => {} },
      { rootTrace: 'absent', readFootprint: () => footprint.promise }
    )
    await agentHookServer.start({
      ...hookServerSettings(settings, () => null),
      userDataPath: userData
    })
    try {
      const getSelectedCodexHomePath = createCodexRuntimeHomeLaunchPreparation({
        getSettings: () => settings,
        getRuntimeHome: () => ({ prepareForCodexLaunchAsync: async () => null })
      })
      const { env } = await resolvePtySpawnHostEnv({
        ...args,
        sessionId: 'pending-shell',
        deps: { ...args.deps, getSelectedCodexHomePath }
      })
      expect(pendingAgentHookBirthProof()).toBe(proof)
      expect(env?.ORCA_AGENT_HOOK_ENDPOINT).toBe(agentHookServer.endpointFilePath)
      expect(env?.ORCA_AGENT_HOOK_TOKEN).toBeTruthy()
      expect(env?.ORCA_AGENT_HOOK_PORT).toBeTruthy()
      expect(env?.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeTruthy()
    } finally {
      footprint.resolve('unknown')
      await proof
      agentHookServer.stop()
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
    const settings = waitingSettings()
    mkdirSync(piDir)
    const source = join(root, 'custom')
    mkdirSync(source)
    const baseSpawnArgs = plainShellArgs(provider, settings, source)
    setLocalPtyProvider(provider)
    try {
      configureLocalPtyProvider({
        getSettings: () => settings,
        trustedTerminalHandleEnv: new Set()
      })
      const daemon = await resolvePtySpawnHostEnv({ ...baseSpawnArgs, sessionId: 'waiting' })
      const local = await provider.build?.(
        'in-process',
        { ...baseSpawnArgs.env },
        { antigravityAccountPrepared: true }
      )
      const paths = [daemon.env, local].flatMap((env) => [
        plugin(assertInsideRoot(env?.ORCA_OPENCODE_CONFIG_DIR)),
        assertInsideRoot(env?.ORCA_OMP_STATUS_EXTENSION),
        join(assertInsideRoot(env?.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR), 'hooks', 'hooks.json'),
        join(piDir, 'extensions', 'orca-agent-status.ts')
      ])
      expect(paths.filter(existsSync)).toEqual([])
      const chosen = {
        ...selected(...pluginAgents, 'claude'),
        agentCmdOverrides: settings.agentCmdOverrides
      }
      await installManagedAgentHooks(chosen, { agents: pluginAgents })
      await getClaudeAgentViewService(userData).reconcile(chosen)
      expect(paths.filter(existsSync)).toEqual(paths)
      const off = selected('pi')
      const view = getClaudeAgentViewService(userData)
      await view.reconcile(off)
      await view.readyForLaunch({ settings: off, awaitingHookDecision: true })
      expect(launch(off, {}).ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
    } finally {
      setLocalPtyProvider(previous)
    }
  })
})
