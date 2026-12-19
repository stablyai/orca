import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type * as UserDataPath from '../persistence/loading-store/user-data-path'
import type { IpcHandleListener, IpcHandleRegistrar } from './lazy-ipc-handle-group'

const {
  mockMainSessionFetch,
  mockRemoveManagedAgentHooks,
  mockReconcileAgentViewConfig,
  testPaths
} = vi.hoisted(() => ({
  mockMainSessionFetch: vi.fn<() => Promise<Response>>(),
  mockRemoveManagedAgentHooks: vi.fn(async () => [
    {
      agent: 'claude' as const,
      state: 'not_installed' as const,
      configPath: '',
      managedHooksPresent: false
    }
  ]),
  mockReconcileAgentViewConfig: vi.fn(async () => {}),
  testPaths: { root: '', home: '', userData: '' }
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return { ...actual, homedir: () => testPaths.home || actual.homedir() }
})

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getPath: (name: string) =>
      name === 'userData' ? testPaths.userData : join(testPaths.root, name),
    quit: vi.fn()
  },
  ipcMain: { handle: vi.fn() },
  shell: { showItemInFolder: vi.fn() }
}))

vi.mock('../network/main-session-fetch', () => ({
  mainSessionFetch: () => mockMainSessionFetch()
}))

vi.mock('../persistence/loading-store/user-data-path', async (importOriginal) => {
  const actual = await importOriginal<typeof UserDataPath>()
  return { ...actual, getCanonicalUserDataPath: () => testPaths.userData }
})

vi.mock('../claude/agent-view/agent-view-config', () => ({
  reconcileClaudeAgentViewConfig: mockReconcileAgentViewConfig
}))

vi.mock('../claude/agent-view/agent-view-plugin', () => ({
  ensureClaudeAgentViewPluginAsync: vi.fn(async () => undefined)
}))

vi.mock('../claude/agent-view/agent-view-uninstall', () => ({
  forgetClaudeAgentViewMarkers: vi.fn(async () => {})
}))

vi.mock('../uninstall/orca-install-identity', () => ({
  findWindowsUninstaller: vi.fn(async () => null),
  resolveOrcaInstallIdentity: vi.fn(async () => ({
    installKind: 'app-bundle',
    otherOrcaBuildName: null,
    appPath: null,
    removeAppCommand: null
  }))
}))

vi.mock('../agent-hooks/installation/managed-agent-hook-controls', () => ({
  getManagedAgentHookStatuses: vi.fn(async () => [
    {
      agent: 'claude',
      state: 'installed',
      configPath: join(testPaths.home, '.claude', 'settings.json'),
      managedHooksPresent: true
    }
  ]),
  removeManagedAgentHooks: mockRemoveManagedAgentHooks
}))

vi.mock('../agent-hooks/installation/opencode-pi-plugin-hook-files', () => ({
  findPluginHookFiles: vi.fn(async () => []),
  removePluginHookFiles: vi.fn(async () => [])
}))

vi.mock('../uninstall/orca-uninstall-background-processes', () => ({
  serviceEntry: vi.fn(async () => null),
  terminalDaemonEntry: vi.fn(async () => null),
  runBackgroundService: vi.fn(async () => null),
  runTerminalDaemon: vi.fn(async () => null)
}))

vi.mock('./cli', () => ({
  readLocalCliInstallStatus: vi.fn(async () => null),
  removeLocalCliRegistration: vi.fn(async () => ({
    state: 'not_installed',
    commandName: 'orca',
    commandPath: null
  }))
}))

vi.mock('../uninstall/orca-uninstall-ssh-hosts', () => ({
  listOrcaUninstallSshHosts: vi.fn(async () => []),
  removeOrcaUninstallSshHostHooks: vi.fn(async () => {})
}))

vi.mock('../daemon/launch/local-terminal-daemon-stop', () => ({
  areTerminalDaemonTargetsApproved: () => true,
  isLocalTerminalDaemonLive: vi.fn(async () => false),
  isTerminalDaemonTargetListed: () => false,
  listLocalTerminalDaemonTargets: vi.fn(async () => []),
  UnverifiedTerminalDaemonError: class extends Error {}
}))

vi.mock('../daemon/providers/lifecycle/daemon-uninstall-shutdown', () => ({
  reconcileUninstallDaemonExits: vi.fn(async () => {}),
  stopTerminalDaemonsForUninstall: vi.fn(async () => {})
}))

vi.mock('../updater/linux-package/linux-update-package-type', () => ({
  getLinuxRootPackageType: () => null
}))

import {
  _resetAgentHookBirthProofForTests,
  pendingAgentHookBirthProof,
  setAgentHookBirthProofObserver,
  startAgentHookBirthProof,
  type AgentHookBirthProofObservation
} from '../agent-hooks/installation/agent-hook-birth-proof'
import { Store } from '../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../persistence/persistence-test-harness'
import { resetRolloutConfigForTests } from '../updater/rollout/rollout-flags'
import { registerOrcaUninstallHandlers } from './orca-uninstall'

const ENV_KEYS = [
  'HOME',
  'XDG_CONFIG_HOME',
  'CODEX_HOME',
  'CLAUDE_CONFIG_DIR',
  'PI_CODING_AGENT_DIR',
  'ORCA_PI_SOURCE_AGENT_DIR',
  'OPENCODE_CONFIG_DIR'
] as const

function createRegistrar() {
  const map = new Map<string, IpcHandleListener>()
  const registrar: IpcHandleRegistrar = {
    handle: (channel, listener) => {
      map.set(channel, listener)
    }
  }
  const invoke = (channel: string, ...args: unknown[]): Promise<unknown> => {
    const fn = map.get(channel)
    if (!fn) {
      throw new Error(`Channel not registered: ${channel}`)
    }
    return Promise.resolve(Reflect.apply(fn, undefined, [{}, ...args]))
  }
  return { registrar, invoke }
}

describe('confirmed uninstall during pending birth-proof rollout fetch', () => {
  const savedEnv = new Map<string, string | undefined>()

  beforeEach(() => {
    testPaths.root = mkdtempSync(join(tmpdir(), 'orca-uninstall-dial-'))
    testPaths.home = join(testPaths.root, 'home')
    testPaths.userData = join(testPaths.root, 'user-data')
    for (const key of ENV_KEYS) {
      savedEnv.set(key, process.env[key])
    }
    process.env.HOME = testPaths.home
    process.env.XDG_CONFIG_HOME = join(testPaths.home, '.config')
    process.env.CODEX_HOME = join(testPaths.home, '.codex')
    process.env.CLAUDE_CONFIG_DIR = join(testPaths.home, '.claude')
    delete process.env.PI_CODING_AGENT_DIR
    delete process.env.ORCA_PI_SOURCE_AGENT_DIR
    delete process.env.OPENCODE_CONFIG_DIR
    installFakeAppEnvironment({ getPath: () => testPaths.userData, isPackaged: () => true })
  })

  afterEach(async () => {
    vi.useRealTimers()
    _resetAgentHookBirthProofForTests()
    resetRolloutConfigForTests()
    mockMainSessionFetch.mockReset()
    mockRemoveManagedAgentHooks.mockClear()
    mockReconcileAgentViewConfig.mockClear()
    await closeTestStores()
    for (const [key, value] of savedEnv.entries()) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
    savedEnv.clear()
    const resolvedTmp = resolve(tmpdir())
    const resolvedRoot = resolve(testPaths.root)
    if (testPaths.root && resolvedRoot.startsWith(`${resolvedTmp}${sep}`)) {
      rmSync(testPaths.root, { recursive: true, force: true })
    }
    testPaths.root = ''
    testPaths.home = ''
    testPaths.userData = ''
  })

  it('demands the pending birth proof so confirmed uninstall settles without waiting on the dial', async () => {
    vi.useFakeTimers()
    mockMainSessionFetch.mockImplementation(() => new Promise<Response>(() => {}))

    let releaseFootprint!: (value: 'absent') => void
    const store = createSqliteTestStore(Store, {
      dataFile: join(testPaths.userData, 'orca-state.json')
    })
    const obs: AgentHookBirthProofObservation[] = []
    setAgentHookBirthProofObserver((o) => obs.push(o))
    startAgentHookBirthProof(store, {
      active: true,
      isPackaged: true,
      appVersion: '1.5.0',
      installId: 'consent-install-uninstall',
      rootTrace: 'absent',
      readFootprint: () => new Promise<'absent'>((r) => (releaseFootprint = r))
    })

    await vi.advanceTimersByTimeAsync(100)
    releaseFootprint('absent')
    await vi.advanceTimersByTimeAsync(700)
    expect(pendingAgentHookBirthProof()).not.toBeNull()

    const { registrar, invoke } = createRegistrar()
    registerOrcaUninstallHandlers(store, registrar)
    const plan = await invoke('orcaUninstall:getPlan')
    if (
      !plan ||
      typeof plan !== 'object' ||
      !('planId' in plan) ||
      typeof plan.planId !== 'string'
    ) {
      throw new Error('Expected uninstall plan with planId')
    }

    const startedAt = performance.now()
    const result = await invoke('orcaUninstall:commitPlan', plan.planId)

    expect(performance.now()).toBe(startedAt)
    expect(result).toMatchObject({ status: 'committed' })
    expect(pendingAgentHookBirthProof()).toBeNull()
    expect(store.getSettings().agentStatusHooksEnabled).toBe(false)
    expect(store.getSettings().agentHookAdmission).toEqual({
      version: 2,
      state: 'new',
      rolloutV1: 'control'
    })
    expect(obs[0]?.detail).toEqual({ outcome: 'new', reason: 'clean', rollout_config: 'timeout' })
    expect(mockRemoveManagedAgentHooks).toHaveBeenCalledTimes(1)
  })
})
