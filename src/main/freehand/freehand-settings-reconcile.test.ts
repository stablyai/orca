import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { WSL_HOOK_FS_METHODS } from '../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { installWslRelayGuestFromHome } from '../agent-hooks/wsl-relay/wsl-hook-relay-guest-install'
import type { WslRelayDistroState } from '../agent-hooks/wsl-relay/wsl-hook-relay-state'
import { applySettingsUpdateSideEffects } from '../ipc/settings/settings-update-side-effects'
import type { Store } from '../persistence/loading-store/store'
import { RuntimeClientSettingsController } from '../runtime/client/settings/runtime-client-settings'
import type { SettingsStore } from '../runtime/client/settings/runtime-client-settings-hook-reconcile'
import type { SshChannelMultiplexer } from '../ssh/protocol/ssh-channel-multiplexer'
import {
  stageLocalPromptFiles,
  TEXT_TASK_DIRECTORY
} from '../text-generation/prompts/source-control-prompt-files'
import { FreehandHookService } from './hook-service'

const applyHooks = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<[]>>(async () => []))

vi.mock('electron', () => ({ app: { isPackaged: false } }))
vi.mock('../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: vi.fn(async () => {}) })
}))
vi.mock('../agent-hooks/installation/managed-agent-hook-controls', () => ({
  applyAgentStatusHooksEnabled: applyHooks
}))
vi.mock('../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../i18n/main-i18n', () => ({ setMainUiLanguage: vi.fn(async () => {}) }))
vi.mock('../menu/register-app-menu', () => ({ rebuildAppMenu: vi.fn() }))
vi.mock('../tray/system-tray', () => ({ rebuildSystemTrayMenu: vi.fn() }))
vi.mock('../workspaces/creation/worktree-root-preparation', () => ({
  prepareLocalWorktreeRootsForRepos: vi.fn(async () => {})
}))
vi.mock('../ipc/worktrees/creation/worktree-base-directory-watcher', () => ({
  scheduleCurrentWorktreeBaseDirectoryWatcherSync: vi.fn()
}))

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  applyHooks.mockClear()
  vi.unstubAllEnvs()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function createMemorySettingsStore(initial: GlobalSettings): SettingsStore {
  let current = initial
  return {
    getSettings: () => current,
    updateSettings: (updates) => {
      current = { ...current, ...updates }
      return current
    },
    updateSettingsAndFlush: async (updates) => {
      current = { ...current, ...updates }
      return current
    },
    runDurableMutation: async (fn) => fn().value,
    isWritesFrozen: () => false
  }
}

describe('Freehand settings reconciliation, profile cleanup, WSL relay, and prompt staging', () => {
  it('routes Freehand FREEHAND_HOME saves into hook reconciliation across desktop IPC and runtime paths', async () => {
    const defaults = getDefaultSettings('/home/user')
    const saveDesktop = async (before: GlobalSettings, env: Record<string, string>) => {
      const sanitizedArgs: Partial<GlobalSettings> = {
        agentDefaultEnv: { ...before.agentDefaultEnv, freehand: env }
      }
      const result = { ...before, ...sanitizedArgs }
      const store: Pick<Store, 'getSettings'> = { getSettings: () => result }
      await applySettingsUpdateSideEffects({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: env-save side effects only read getSettings.
        store: store as Store,
        sanitizedArgs,
        before,
        result
      })
      return result
    }

    const pinned = await saveDesktop(defaults, { FREEHAND_HOME: '/srv/freehand-a' })
    expect(applyHooks).toHaveBeenCalledTimes(1)
    expect(applyHooks.mock.calls[0]).toEqual([
      true,
      pinned,
      expect.objectContaining({ agents: ['freehand'] })
    ])

    // Unrelated env var edits and disabled-hook edits are no-ops.
    await saveDesktop(pinned, { FREEHAND_HOME: '/srv/freehand-a', OTHER: '1' })
    await saveDesktop({ ...defaults, agentStatusHooksEnabled: false }, { FREEHAND_HOME: '/srv/x' })
    await saveDesktop({ ...defaults, disabledTuiAgents: ['freehand'] }, { FREEHAND_HOME: '/srv/x' })
    expect(applyHooks).toHaveBeenCalledTimes(1)

    // Runtime controller update() and mutateAgentLaunch() reconcile Freehand env saves (including v3 admission).
    applyHooks.mockClear()
    const admitted: GlobalSettings = {
      ...defaults,
      agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['freehand'] }
    }
    const store = createMemorySettingsStore(admitted)
    const controller = new RuntimeClientSettingsController(store)

    await controller.update({ agentDefaultEnv: { freehand: { FREEHAND_HOME: '/srv/freehand-b' } } })
    expect(applyHooks).toHaveBeenCalledTimes(1)
    expect(applyHooks.mock.calls[0]?.[2]).toEqual(expect.objectContaining({ agents: ['freehand'] }))

    await controller.mutateAgentLaunch({
      type: 'environment-set',
      agent: 'freehand',
      name: 'FREEHAND_HOME',
      value: '/srv/freehand-c'
    })
    await controller['reconciliationTail']
    expect(applyHooks).toHaveBeenCalledTimes(2)
    expect(applyHooks.mock.calls[1]?.[2]).toEqual(expect.objectContaining({ agents: ['freehand'] }))

    // Unrelated environment-set mutation is a no-op.
    await controller.mutateAgentLaunch({
      type: 'environment-set',
      agent: 'freehand',
      name: 'UNRELATED_VAR',
      value: 'hello'
    })
    await controller['reconciliationTail']
    expect(applyHooks).toHaveBeenCalledTimes(2)
  })

  it('removes managed hooks from previously selected Freehand profiles after switching profiles', async () => {
    const home = makeTempDir('orca-fh-switch-home-')
    const processHome = join(home, 'process-fh')
    const profileA = join(home, 'profile-a')
    const profileB = join(home, 'profile-b')
    mkdirSync(processHome, { recursive: true })
    mkdirSync(profileA, { recursive: true })
    mkdirSync(profileB, { recursive: true })
    vi.stubEnv('HOME', home)
    vi.stubEnv('FREEHAND_HOME', processHome)

    const service = new FreehandHookService()
    const settingsA = { agentDefaultEnv: { freehand: { FREEHAND_HOME: profileA } } }
    const settingsB = { agentDefaultEnv: { freehand: { FREEHAND_HOME: profileB } } }

    expect((await service.install({ launchSettings: settingsA })).state).toBe('installed')
    expect((await service.install({ launchSettings: settingsB })).state).toBe('installed')
    expect(readFileSync(join(profileA, 'config.json'), 'utf8')).toContain('freehand-hook')
    expect(readFileSync(join(profileB, 'config.json'), 'utf8')).toContain('freehand-hook')

    // Disable hooks while profileB is active; profileA must also be cleaned up.
    expect((await service.remove({ launchSettings: settingsB })).state).toBe('not_installed')
    expect(readFileSync(join(processHome, 'config.json'), 'utf8')).not.toContain('freehand-hook')
    expect(readFileSync(join(profileB, 'config.json'), 'utf8')).not.toContain('freehand-hook')
    expect(readFileSync(join(profileA, 'config.json'), 'utf8')).not.toContain('freehand-hook')
  })

  it('preserves literal $& characters in staged FREEHAND_HOME paths during prompt directory staging', () => {
    const root = makeTempDir('orca-fh-dollar-')
    const dollarTmp = join(root, '$&')
    mkdirSync(dollarTmp, { recursive: true })
    vi.stubEnv('TMPDIR', dollarTmp)
    vi.stubEnv('TMP', dollarTmp)
    vi.stubEnv('TEMP', dollarTmp)

    let stagedDir = ''
    const staged = stageLocalPromptFiles(
      {
        binary: 'freehand',
        args: [],
        label: 'Freehand',
        stdinPayload: 'hello',
        env: { FREEHAND_HOME: TEXT_TASK_DIRECTORY },
        taskFiles: [
          { name: 'policy.txt', content: `dir=${TEXT_TASK_DIRECTORY}`, interpolateDirectory: true }
        ]
      },
      (directory) => {
        stagedDir = directory
      }
    )
    expect(stagedDir).toContain('$&')
    expect(staged.env?.FREEHAND_HOME).toBe(stagedDir)
    expect(staged.env?.FREEHAND_HOME).not.toContain(TEXT_TASK_DIRECTORY)
    expect(readFileSync(join(stagedDir, 'policy.txt'), 'utf8')).toContain('$&')
  })

  it('forwards guest-reported FREEHAND_HOME from WSL relay handshake into installRemoteManagedAgentHooks', async () => {
    const installHooks = vi.fn<(...args: unknown[]) => Promise<[]>>(async () => [])
    const muxStub = {
      isDisposed: () => false,
      request: vi.fn(async (method: string) => {
        if (method === WSL_HOOK_FS_METHODS.home) {
          return { ok: true, home: '/home/dev', freehandHome: '/srv/custom-freehand' }
        }
        if (method === 'preflight.detectAgents') {
          return { agents: ['freehand'] }
        }
        return { ok: false, errno: 'ENOENT', message: 'unsupported' }
      })
    }
    const state: WslRelayDistroState = {
      distro: 'Ubuntu',
      phase: 'running',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub mux implements request/isDisposed.
      mux: muxStub as unknown as SshChannelMultiplexer,
      launchKinds: new Set(),
      failures: 0,
      cooldownUntil: 0
    }
    await installWslRelayGuestFromHome(
      {
        installHooks,
        installCodex: vi.fn(async () => null),
        managedHookSettings: () => ({}),
        pluginSources: () => ({}),
        warn: vi.fn()
      },
      state,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub mux implements request/isDisposed.
      muxStub as unknown as SshChannelMultiplexer,
      'inst-1'
    )
    expect(state.freehandHomeDir).toBe('/srv/custom-freehand')
    expect(installHooks).toHaveBeenCalledTimes(1)
    expect(installHooks.mock.calls[0]?.[1]).toBe('/home/dev')
    expect(installHooks.mock.calls[0]?.[2]).toEqual(
      expect.objectContaining({
        agents: ['freehand'],
        freehandHomeDir: '/srv/custom-freehand'
      })
    )
  })
})
