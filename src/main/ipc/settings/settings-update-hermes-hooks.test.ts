import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  _resetAgentHookBirthProofForTests,
  pendingAgentHookBirthProof,
  setAgentHookBirthProofObserver,
  startAgentHookBirthProof,
  type AgentHookBirthProofObservation
} from '../../agent-hooks/installation/agent-hook-birth-proof'
import { Store } from '../../persistence/loading-store/store'
import { reconcileAgentView } from '../../runtime/client/settings/runtime-client-settings-hook-reconcile'
import { resetRolloutConfigForTests } from '../../updater/rollout/rollout-flags'
import { applySettingsUpdateSideEffects } from './settings-update-side-effects'

const { applyHooks, agentViewReconcile, mockMainSessionFetch } = vi.hoisted(() => ({
  applyHooks: vi.fn(async () => []),
  agentViewReconcile: vi.fn(async (_settings?: unknown) => {}),
  mockMainSessionFetch: vi.fn<() => Promise<Response>>()
}))

vi.mock('electron', () => ({ app: { isPackaged: false } }))
vi.mock('../../network/main-session-fetch', () => ({
  mainSessionFetch: () => mockMainSessionFetch()
}))
vi.mock('../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: agentViewReconcile })
}))
vi.mock('../../agent-hooks/installation/managed-agent-hook-controls', () => ({
  applyAgentStatusHooksEnabled: applyHooks
}))
vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../i18n/main-i18n', () => ({ setMainUiLanguage: vi.fn(async () => {}) }))
vi.mock('../../menu/register-app-menu', () => ({ rebuildAppMenu: vi.fn() }))
vi.mock('../../tray/system-tray', () => ({ rebuildSystemTrayMenu: vi.fn() }))
vi.mock('../../browser/sessions/profiles/browser-session-registry', () => ({
  browserSessionRegistry: { listProfiles: () => [] }
}))
vi.mock('../../workspaces/creation/worktree-root-preparation', () => ({
  prepareLocalWorktreeRootsForRepos: vi.fn(async () => {})
}))
vi.mock('../worktrees/creation/worktree-base-directory-watcher', () => ({
  scheduleCurrentWorktreeBaseDirectoryWatcherSync: vi.fn()
}))

async function saveSettings(
  before: GlobalSettings,
  sanitizedArgs: Partial<GlobalSettings>
): Promise<GlobalSettings> {
  const result = { ...before, ...sanitizedArgs }
  await applySettingsUpdateSideEffects({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an Arguments save reads only getSettings from the store.
    store: { getSettings: () => result } as unknown as Store,
    sanitizedArgs,
    before,
    result
  })
  return result
}

const saveHermesArguments = (before: GlobalSettings, value: string) =>
  saveSettings(before, { agentDefaultArgs: { ...before.agentDefaultArgs, hermes: value } })

describe('saving Hermes Arguments in the desktop settings', () => {
  it("gives only Hermes' newly selected profile Orca's plugin", async () => {
    const defaults = getDefaultSettings('/home/user')
    const work = await saveHermesArguments(defaults, '-p work')
    expect(applyHooks).toHaveBeenCalledTimes(1)
    expect(applyHooks.mock.calls[0]).toEqual([
      true,
      work,
      expect.objectContaining({ agents: ['hermes'], userInitiated: true })
    ])

    // Saves that keep the profile, or with Hermes' hooks off, start no install.
    await saveHermesArguments(work, '--yolo -p work')
    await saveHermesArguments({ ...defaults, agentStatusHooksEnabled: false }, '-p work')
    await saveHermesArguments({ ...defaults, disabledTuiAgents: ['hermes'] }, '-p work')
    expect(applyHooks).toHaveBeenCalledTimes(1)
  })

  it('gives the Hermes home a launch env newly pins the plugin', async () => {
    applyHooks.mockClear()
    const defaults = getDefaultSettings('/home/user')
    const saveHermesEnv = (before: GlobalSettings, env: Record<string, string>) =>
      saveSettings(before, { agentDefaultEnv: { ...before.agentDefaultEnv, hermes: env } })
    const pinned = await saveHermesEnv(defaults, { HERMES_HOME: '/srv/hermes' })
    expect(applyHooks).toHaveBeenCalledTimes(1)
    expect(applyHooks.mock.calls[0]).toEqual([
      true,
      pinned,
      expect.objectContaining({ agents: ['hermes'] })
    ])

    // Other variables leave Hermes where it runs.
    await saveHermesEnv(pinned, { HERMES_HOME: '/srv/hermes', FOO: '1' })
    expect(applyHooks).toHaveBeenCalledTimes(1)
  })
})

describe('foreground settings saves during pending birth-proof rollout fetch', () => {
  afterEach(() => {
    vi.useRealTimers()
    _resetAgentHookBirthProofForTests()
    resetRolloutConfigForTests()
    mockMainSessionFetch.mockReset()
    agentViewReconcile.mockClear()
  })

  it('settles immediately for onboarding/settings saves and RPC reconcile without waiting on network', async () => {
    vi.useFakeTimers()
    mockMainSessionFetch.mockImplementation(() => new Promise<Response>(() => {}))

    let releaseFootprint!: (value: 'absent') => void
    const store = new Store({ serializedState: '{}' })
    const before = store.getSettings()
    const obs: AgentHookBirthProofObservation[] = []
    setAgentHookBirthProofObserver((o) => obs.push(o))
    startAgentHookBirthProof(
      {
        profileBornThisLoad: true,
        updateSettings: (updates) => store.updateSettings(updates),
        getSettings: () => store.getSettings()
      },
      {
        active: true,
        isPackaged: true,
        appVersion: '1.5.0',
        installId: 'consent-install-3',
        rootTrace: 'absent',
        readFootprint: () => new Promise<'absent'>((r) => (releaseFootprint = r))
      }
    )

    await vi.advanceTimersByTimeAsync(100)
    releaseFootprint('absent')
    await vi.advanceTimersByTimeAsync(700)
    expect(pendingAgentHookBirthProof()).not.toBeNull()

    const result = store.updateSettings({ defaultTuiAgent: 'claude' })
    await applySettingsUpdateSideEffects({
      store,
      sanitizedArgs: { defaultTuiAgent: 'claude' },
      before,
      result
    })

    expect(pendingAgentHookBirthProof()).toBeNull()
    expect(store.getSettings().agentHookAdmission).toEqual({
      version: 2,
      state: 'new',
      rolloutV1: 'control'
    })
    expect(obs[0]?.detail).toEqual({ outcome: 'new', reason: 'clean', rollout_config: 'timeout' })
    expect(agentViewReconcile).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultTuiAgent: 'claude',
        agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'control' }
      })
    )

    // RPC settings reconcile also releases a pending rollout wait immediately.
    _resetAgentHookBirthProofForTests()
    resetRolloutConfigForTests()
    agentViewReconcile.mockClear()
    let releaseFootprint2!: (value: 'absent') => void
    const store2 = new Store({ serializedState: '{}' })
    startAgentHookBirthProof(
      {
        profileBornThisLoad: true,
        updateSettings: (updates) => store2.updateSettings(updates),
        getSettings: () => store2.getSettings()
      },
      {
        active: true,
        isPackaged: true,
        appVersion: '1.5.0',
        installId: 'consent-install-3',
        rootTrace: 'absent',
        readFootprint: () => new Promise<'absent'>((r) => (releaseFootprint2 = r))
      }
    )
    await vi.advanceTimersByTimeAsync(100)
    releaseFootprint2('absent')
    await vi.advanceTimersByTimeAsync(700)
    await reconcileAgentView(store2.getSettings(), () => store2.getSettings())
    expect(pendingAgentHookBirthProof()).toBeNull()
    expect(store2.getSettings().agentHookAdmission).toEqual({
      version: 2,
      state: 'new',
      rolloutV1: 'control'
    })
  })
})
