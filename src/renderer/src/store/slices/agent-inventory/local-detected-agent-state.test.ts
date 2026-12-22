import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { localAgentInventoryContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { wslDistroStoppedMessage } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

const COMPLETE_INVENTORY = localAgentInventoryContextKey(undefined, true)
const settingsWith = (disabledTuiAgents: TuiAgent[]) =>
  createGlobalSettingsFixture({ disabledTuiAgents })

beforeEach(() => {
  useAppStore.getState().clearLocalDetectedAgents()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  useAppStore.getState().clearLocalDetectedAgents()
})

describe("this computer's agent inventory", () => {
  it('distinguishes failed complete detection from a truly empty inventory', async () => {
    const detectAgents = vi
      .fn<() => Promise<string[]>>()
      .mockRejectedValueOnce(new Error('PATH probe failed'))
      .mockResolvedValueOnce([])
    vi.stubGlobal('window', { api: { preflight: { detectAgents } } })

    await useAppStore.getState().ensureAllDetectedAgents()
    expect(useAppStore.getState().readLocalAgentInventory(undefined, true)).toEqual({
      ids: [],
      state: 'failed'
    })

    await useAppStore.getState().ensureAllDetectedAgents()
    expect(useAppStore.getState().readLocalAgentInventory(undefined, true)).toEqual({
      ids: [],
      state: 'successful'
    })
  })

  it('exposes a failed stale complete revalidation without discarding the cached installed agents', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    let failRefresh: (error: Error) => void = () => {}
    const refreshAgents = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            failRefresh = reject
          })
      )
      .mockResolvedValueOnce({
        agents: ['codex', 'claude'],
        pathSource: 'shell_hydrate',
        pathFailureReason: null
      })
    vi.stubGlobal('window', {
      api: { preflight: { detectAgents: async () => ['codex'], refreshAgents } }
    })
    await useAppStore.getState().ensureAllDetectedAgents()
    vi.advanceTimersByTime(60_000)
    const refresh = useAppStore.getState().refreshDetectedAgentsIfStale(undefined, true)
    expect(useAppStore.getState().readLocalAgentInventory(undefined, true)).toEqual({
      ids: ['codex'],
      state: 'pending'
    })
    // Main rejects degraded hydration that loses a previous CLI only for background refreshes.
    expect(refreshAgents).toHaveBeenCalledWith({ backgroundPreviousAgents: ['codex'] })
    failRefresh(new Error('degraded shell hydration omitted codex'))
    await refresh
    expect(useAppStore.getState().readLocalAgentInventory(undefined, true)).toEqual({
      ids: ['codex'],
      state: 'failed'
    })
    await useAppStore.getState().refreshAllDetectedAgents()
    expect(useAppStore.getState().readLocalAgentInventory(undefined, true)).toEqual({
      ids: ['codex', 'claude'],
      state: 'successful'
    })
  })

  // Settings reads the complete inventory, which the disabled list does not filter: a toggle must not
  // blank it. A probe that ran against the old disabled list must not land in the enabled one.
  it('keeps the complete inventory and discards a stale enabled probe when the disabled list changes', async () => {
    let answerStaleProbe: (ids: string[]) => void = () => {}
    vi.stubGlobal('window', {
      api: {
        preflight: {
          detectAgents: () =>
            new Promise<string[]>((resolve) => {
              answerStaleProbe = resolve
            })
        }
      }
    })
    useAppStore.setState({
      settings: settingsWith([]),
      localDetectedAgentIdsByContext: { [COMPLETE_INVENTORY]: ['claude', 'codex'] }
    })
    const staleProbe = useAppStore.getState().ensureDetectedAgents()

    useAppStore.setState({ settings: settingsWith(['codex']) })
    answerStaleProbe(['claude', 'codex'])
    await staleProbe

    expect(useAppStore.getState().localDetectedAgentIdsByContext).toEqual({
      [COMPLETE_INVENTORY]: ['claude', 'codex']
    })
  })

  // The dropped enabled list is not the refresh's to fill: a failure must not cache it as a usable [].
  it('leaves the enabled inventory to be re-probed when a complete refresh spanning a toggle fails', async () => {
    let failRefresh: (error: Error) => void = () => {}
    const detectAgents = vi.fn(async () => ['claude'])
    vi.stubGlobal('window', {
      api: {
        preflight: {
          detectAgents,
          refreshAgents: () =>
            new Promise((_resolve, reject) => {
              failRefresh = reject
            })
        }
      }
    })
    useAppStore.setState({
      settings: settingsWith([]),
      localDetectedAgentIdsByContext: {
        [COMPLETE_INVENTORY]: ['claude', 'codex'],
        host: ['claude', 'codex']
      }
    })
    const refresh = useAppStore.getState().refreshAllDetectedAgents()

    useAppStore.setState({ settings: settingsWith(['codex']) })
    failRefresh(new Error('PATH probe failed'))
    await refresh

    expect(useAppStore.getState().localDetectedAgentIdsByContext).toEqual({
      [COMPLETE_INVENTORY]: ['claude', 'codex']
    })
    await expect(useAppStore.getState().ensureDetectedAgents()).resolves.toEqual(['claude'])
    expect(detectAgents).toHaveBeenCalledTimes(1)
  })

  // After the toggle a newer enabled refresh owns the legacy fields; the older complete one must not end its spinner.
  it('leaves the legacy refresh state to a newer enabled refresh when a complete refresh spans a toggle', async () => {
    const answers: ((result: { agents: string[]; pathSource: string }) => void)[] = []
    vi.stubGlobal('window', {
      api: {
        preflight: {
          refreshAgents: () =>
            new Promise((resolve) => {
              answers.push(resolve)
            })
        }
      }
    })
    useAppStore.setState({ settings: settingsWith([]) })
    const completeRefresh = useAppStore.getState().refreshAllDetectedAgents()

    useAppStore.setState({ settings: settingsWith(['codex']) })
    void useAppStore.getState().refreshDetectedAgents()
    answers[0]({ agents: ['claude', 'codex'], pathSource: 'shell_hydrate' })
    await completeRefresh

    expect(useAppStore.getState()).toMatchObject({
      detectedAgentIds: null,
      isRefreshingAgents: true
    })
  })

  it('silently revalidates stale local inventory to surface newly installed CLIs without churning unchanged references', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    let resolveDetect: (ids: string[]) => void = () => {}
    let observedRefreshingDuringStale = false
    const refreshAgents = vi.fn(async () => {
      observedRefreshingDuringStale = useAppStore.getState().isRefreshingAgents
      return { agents: ['codex'], pathSource: 'shell_hydrate', pathFailureReason: null }
    })
    vi.stubGlobal('window', {
      api: {
        preflight: {
          detectAgents: () =>
            new Promise<string[]>((resolve) => {
              resolveDetect = resolve
            }),
          refreshAgents
        }
      }
    })

    // Cold and in-flight initial detection never spawns a competing refresh.
    await useAppStore.getState().refreshDetectedAgentsIfStale()
    const initialDetect = useAppStore.getState().ensureDetectedAgents()
    await useAppStore.getState().refreshDetectedAgentsIfStale()
    resolveDetect(['codex'])
    await initialDetect
    expect(refreshAgents).not.toHaveBeenCalled()

    // A fresh cache skips revalidation; a stale unchanged check preserves array identity and UI flags.
    await useAppStore.getState().refreshDetectedAgentsIfStale()
    expect(refreshAgents).not.toHaveBeenCalled()
    const unchangedRef = useAppStore.getState().localDetectedAgentIdsByContext.host
    vi.advanceTimersByTime(60_000)
    await useAppStore.getState().refreshDetectedAgentsIfStale()
    expect(refreshAgents).toHaveBeenCalledTimes(1)
    expect(observedRefreshingDuringStale).toBe(false)
    expect(useAppStore.getState().localDetectedAgentIdsByContext.host).toBe(unchangedRef)

    // After another stale window, a newly installed CLI appears in the cached list.
    refreshAgents.mockResolvedValueOnce({
      agents: ['codex', 'antigravity'],
      pathSource: 'shell_hydrate',
      pathFailureReason: null
    })
    vi.advanceTimersByTime(60_000)
    await useAppStore.getState().refreshDetectedAgentsIfStale()
    expect(useAppStore.getState().localDetectedAgentIdsByContext.host).toEqual([
      'codex',
      'antigravity'
    ])
    expect(useAppStore.getState().detectedAgentIds).toEqual(['codex', 'antigravity'])
  })

  it('keeps a usable cached list intact across WSL stopped-distro refusals and picks up new agents once the distro runs again', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const detectAgents = vi.fn(async () => ['claude', 'codex'])
    const refreshAgents = vi.fn(
      async (): Promise<{
        agents: string[]
        pathSource: string
        pathFailureReason: null
      }> => {
        throw new Error(wslDistroStoppedMessage('Ubuntu'))
      }
    )
    vi.stubGlobal('window', {
      api: { preflight: { detectAgents, refreshAgents } }
    })

    await useAppStore.getState().ensureDetectedAgents()
    vi.advanceTimersByTime(60_000)
    await useAppStore.getState().refreshDetectedAgentsIfStale()
    // Cached agents stay available (not wiped or marked refused/failed) and immediate reopen cools down.
    expect(useAppStore.getState().readLocalAgentInventory()).toEqual({
      ids: ['claude', 'codex'],
      state: 'successful'
    })
    expect(useAppStore.getState().readLocalAgentInventoryRefusal()).toBeNull()
    await useAppStore.getState().refreshDetectedAgentsIfStale()
    expect(refreshAgents).toHaveBeenCalledTimes(1)

    // Subsequent ensureDetectedAgents and stale refresh recover cleanly once the distro runs again.
    await expect(useAppStore.getState().ensureDetectedAgents()).resolves.toEqual([
      'claude',
      'codex'
    ])
    refreshAgents.mockResolvedValueOnce({
      agents: ['claude', 'codex', 'antigravity'],
      pathSource: 'shell_hydrate',
      pathFailureReason: null
    })
    vi.advanceTimersByTime(60_000)
    await useAppStore.getState().refreshDetectedAgentsIfStale()
    expect(useAppStore.getState().localDetectedAgentIdsByContext.host).toEqual([
      'claude',
      'codex',
      'antigravity'
    ])
  })

  it('does not block or leak isRefreshingAgents when an explicit refresh runs alongside a background revalidation', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    let resolveBackground: (result: { agents: string[]; pathSource: string }) => void = () => {}
    let resolveExplicit: (result: { agents: string[]; pathSource: string }) => void = () => {}
    const refreshAgents = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<{ agents: string[]; pathSource: string }>((resolve) => {
            resolveBackground = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<{ agents: string[]; pathSource: string }>((resolve) => {
            resolveExplicit = resolve
          })
      )
    vi.stubGlobal('window', {
      api: {
        preflight: {
          detectAgents: async () => ['codex'],
          refreshAgents
        }
      }
    })

    await useAppStore.getState().ensureDetectedAgents()
    vi.advanceTimersByTime(60_000)
    const background = useAppStore.getState().refreshDetectedAgentsIfStale()
    const explicit = useAppStore.getState().refreshDetectedAgents()
    expect(useAppStore.getState().isRefreshingAgents).toBe(true)

    // Explicit refresh owns the outcome; the superseded background check must not overwrite it or leave spinner stuck.
    resolveExplicit({ agents: ['codex', 'antigravity'], pathSource: 'shell_hydrate' })
    await explicit
    expect(useAppStore.getState().isRefreshingAgents).toBe(false)

    resolveBackground({ agents: ['codex'], pathSource: 'shell_hydrate' })
    await background
    expect(useAppStore.getState().isRefreshingAgents).toBe(false)
    expect(useAppStore.getState().localDetectedAgentIdsByContext.host).toEqual([
      'codex',
      'antigravity'
    ])
  })
})
