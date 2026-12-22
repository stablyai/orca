import type { IPty } from 'node-pty'
import * as localRuntime from '../../../providers/local-pty/local-pty-runtime-spawn'
import * as localSession from '../../../providers/local-pty/local-pty-session-activation'
import { ptyHookSettings } from '../../../agent-hooks/installation/agent-hook-host-settings'
import { piTitlebarExtensionService } from '../../../pi/managed-extensions/titlebar-extension-service'
import { createRuntimePtySpawnState } from '../runtime/spawn-state'
import { runPtySpawn } from '../spawn/spawn-operation'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import type { LocalPtyProviderOptions } from '../../../providers/local-pty/local-pty-provider-types'
import { getLocalPtyProvider, setLocalPtyProvider } from '../provider/registry'
import { configureLocalPtyProvider } from '../provider/local-configure'
import { resolvePtySpawnHostEnv } from './spawn-host-env'
import { existsSync, mkdirSync, mkdtempDisposableSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  waitingPlugins,
  pluginAgents
} from '../../../agent-hooks/installation/managed-agent-hook-status-report'
import { installManagedAgentHooks } from '../../../agent-hooks/installation/managed-agent-hook-controls'
import { completePaneAdoption } from '../pane/complete-pane-adoption'
import type { Store } from '../../../persistence/loading-store/store'
import { openCodeHookService } from '../../../opencode/status-hooks/hook-service'
let fixture: ReturnType<typeof mkdtempDisposableSync>
let root: string,
  tempHome: string,
  userData: string,
  xdgConfigHome: string,
  piDir: string,
  ompDir: string
beforeEach(() => {
  fixture = mkdtempDisposableSync(join(tmpdir(), 'orca-plugin-start-'))
  root = fixture.path
  tempHome = join(root, 'home')
  userData = join(root, 'data')
  xdgConfigHome = join(root, 'xdg')
  piDir = join(tempHome, '.pi', 'agent')
  ompDir = join(tempHome, '.omp', 'agent')
  for (const dir of [userData, join(tempHome, '.pi'), join(tempHome, '.omp')]) {
    mkdirSync(dir, { recursive: true })
  }
  for (const key of [
    'OPENCODE_CONFIG_DIR',
    'ORCA_PI_SOURCE_AGENT_DIR',
    'PI_CODING_AGENT_DIR',
    'ORCA_OMP_SOURCE_AGENT_DIR',
    'PI_CONFIG_DIR'
  ]) {
    vi.stubEnv(key, undefined)
  }
  for (const [key, value] of Object.entries({
    HOME: tempHome,
    USERPROFILE: tempHome,
    SHELL: '/bin/sh',
    XDG_CONFIG_HOME: xdgConfigHome,
    CODEX_HOME: join(root, 'codex'),
    CLAUDE_CONFIG_DIR: join(root, 'claude')
  })) {
    vi.stubEnv(key, value)
  }
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => userData,
    getVersion: () => '0',
    isPackaged: () => false,
    getCliLauncherPath: () => join(root, 'orca'),
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  waitingPlugins.clear()
  vi.unstubAllEnvs()
  fixture.remove()
})
function selected(
  ...selectedHookIds: ('opencode' | 'opencode2' | 'pi' | 'omp' | 'claude')[]
): GlobalSettings {
  return {
    ...getDefaultSettings(tempHome),
    agentStatusHooksEnabled: true,
    agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds }
  }
}
function waitingSettings(): GlobalSettings {
  return {
    ...selected(),
    agentStatusHooksEnabled: false,
    agentHookAdmission: { version: 3, phase: 'waiting', autoOff: true },
    agentCmdOverrides: Object.fromEntries(pluginAgents.map((a) => [a, process.execPath]))
  }
}
function assertInsideRoot(path?: string) {
  expect(path?.startsWith(root)).toBe(true)
  return path!
}
const plugin = (dir: string) => join(dir, 'plugins', 'orca-opencode-status.js')

it.each(['chat', 'during', 'partial'])(
  'restores live plugin destinations after %s',
  async (scenario) => {
    let state = waitingSettings()
    if (scenario === 'chat') {
      state.agentHookAdmission = { version: 3, phase: 'settled', autoOff: true }
    }
    if (scenario === 'partial') {
      state = { ...selected('pi'), agentCmdOverrides: state.agentCmdOverrides }
    }
    const enabled = selected('opencode')
    const choose = async () => {
      state = enabled
      await installManagedAgentHooks(state, { agents: ['opencode'] })
    }
    const id = 'kept'
    const provider = new LocalPtyProvider()
    vi.spyOn(provider, 'spawn').mockImplementation(async () => {
      if (scenario === 'during') {
        await choose()
      }
      return { id, isReattach: true, wslDistro: null }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: persisted owner only needs settings and the binding commit.
    const store = {
      getSettings: () => state,
      persistPtyBinding: async () => true
    } as unknown as Store
    const result = await completePaneAdoption({
      runtime: undefined,
      store,
      provider,
      worktreeId: 'folder:f-1',
      owner: {
        tabId: 'tab-1',
        leafId: '11111111-1111-4111-8111-111111111111',
        ptyId: id,
        hasPersistedBinding: true
      },
      spawnOptions: { cols: 80, rows: 24 }
    })
    expect(result?.outcome.kind).toBe('adopted')
    if (scenario !== 'during') {
      await choose()
    }
    await vi.waitFor(() => expect(existsSync(plugin(join(xdgConfigHome, 'opencode')))).toBe(true))
  }
)

it.each(['failed', 'cancelled'])(
  'drops a %s daemon preparation without replacing a live owner',
  async (mode) => {
    const state = createRuntimePtySpawnState(makeRuntimePtySpawnTestDeps(), { cols: 80, rows: 24 })
    const id = 'shared'
    const winner = join(root, 'winner')
    openCodeHookService.buildPtyEnv(id, undefined, winner, 'waiting')
    await expect(
      runPtySpawn({
        state,
        prepare: async () => {
          openCodeHookService.buildPtyEnv(id, undefined, root, 'waiting')
          openCodeHookService.buildPtyEnv('new', undefined, root, 'waiting')
          if (mode === 'cancelled') {
            throw new DOMException('cancelled', 'AbortError')
          }
          throw new Error('failed')
        },
        facts: () => ({ sessionId: id, paneKey: null }),
        commit: async () => {
          throw new Error('unreachable')
        }
      })
    ).rejects.toThrow(mode)
    expect(waitingPlugins.size).toBe(1)
    await installManagedAgentHooks(selected('opencode'), { agents: ['opencode'] })
    expect(existsSync(plugin(winner))).toBe(true)
    expect(existsSync(plugin(root))).toBe(false)
  }
)

it.each(['cancelled', 'failed'])('drops a %s local preflight', async (mode) => {
  const provider = new LocalPtyProvider()
  const signal = AbortSignal.abort()
  provider.configure({
    buildSpawnEnv: (id, env) => {
      openCodeHookService.buildPtyEnv(id, undefined, root, 'waiting')
      if (mode === 'failed') {
        throw new Error('failed')
      }
      return env
    }
  })
  await expect(
    provider.spawn({ cwd: root, prevalidatedCwd: root, cols: 80, rows: 24, signal })
  ).rejects.toThrow(mode === 'failed' ? 'failed' : 'client_disconnected')
  expect(waitingPlugins.size).toBe(0)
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
  settings.agentDefaultEnv = {
    pi: { PI_CODING_AGENT_DIR: join(root, 'other-pi') },
    omp: { PI_CONFIG_DIR: '.other' }
  }
  mkdirSync(join(root, 'other-pi'))
  mkdirSync(join(tempHome, '.other', 'agent'), { recursive: true })
  mkdirSync(ompDir)
  mkdirSync(piDir)
  const source = join(root, 'custom')
  mkdirSync(source)
  let current = settings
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
      getSettings: () => current,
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
      agentDefaultEnv: settings.agentDefaultEnv,
      agentCmdOverrides: settings.agentCmdOverrides
    }
    await installManagedAgentHooks(chosen, { agents: pluginAgents })
    await getClaudeAgentViewService(userData).reconcile(chosen)
    expect(paths.filter(existsSync)).toEqual(paths)
    expect(existsSync(join(root, 'other-pi', 'extensions'))).toBe(false)
    expect(existsSync(join(tempHome, '.other', 'agent', 'extensions'))).toBe(false)
    const off = selected('pi')
    current = off
    const view = getClaudeAgentViewService(userData)
    await view.reconcile(off)
    await view.readyForLaunch({ settings: off, awaitingHookDecision: true })
    const fresh = await provider.build?.(
      'fresh',
      { ...baseSpawnArgs.env },
      { antigravityAccountPrepared: true }
    )
    expect(fresh?.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
  } finally {
    setLocalPtyProvider(previous)
  }
})

it.each(
  ['local', 'daemon'].flatMap((host) =>
    ['before', 'during', 'after'].map((timing) => ({ host, timing }))
  )
)('honors a choice $timing $host startup', async ({ host, timing }) => {
  const config = join(root, host)
  let settings = waitingSettings()
  const getSettings = () => settings
  const choose = async () => {
    settings = selected('opencode')
    await installManagedAgentHooks(settings, { agents: ['opencode'] })
  }
  const prepare = async (id: string) => {
    const allowed = ptyHookSettings(getSettings, false).options().allowLocalHook
    openCodeHookService.buildPtyEnv(
      id,
      undefined,
      config,
      allowed?.('opencode') ? 'managed' : 'waiting'
    )
    if (timing === 'during') {
      await choose()
      expect(existsSync(plugin(config))).toBe(false)
    }
  }
  if (timing === 'before') {
    await choose()
  }
  const args = { cols: 80, rows: 24, cwd: root, prevalidatedCwd: root }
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
    await provider.spawn(args)
  } else {
    const state = createRuntimePtySpawnState(
      { ...makeRuntimePtySpawnTestDeps(), getSettings },
      args
    )
    vi.spyOn(state.provider, 'spawn').mockResolvedValue({ id: host })
    await runPtySpawn({
      state,
      prepare: () => prepare(host),
      facts: () => ({ sessionId: host, paneKey: null }),
      commit: async () => ({ kind: 'committed', result: state.result })
    })
  }
  if (timing === 'after') {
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
      piTitlebarExtensionService.buildPtyEnv('pane', dir, 'pi', { waiting: true, cliOnPath: true })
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
