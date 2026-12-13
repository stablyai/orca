// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentCliAutoUpdateState } from '../../../../shared/updater/agent-cli-update-mode'
import { useAppStore } from '@/store/index'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import { useLocalAgentCliUpdateCheck } from './use-local-agent-cli-update-check'

const initial = useAppStore.getState()

describe('useLocalAgentCliUpdateCheck', () => {
  const checkAgentCliUpdates = vi.fn(async () => {})
  const clearAgentCliUpdates = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers()
    checkAgentCliUpdates.mockClear()
    clearAgentCliUpdates.mockClear()
    useAppStore.setState({
      settings: createGlobalSettingsFixture({ checkAgentCliUpdates: true }),
      checkAgentCliUpdates,
      clearAgentCliUpdates
    })
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    useAppStore.setState(initial, true)
  })

  it('only schedules detection until the first claim and never schedules after dismissal', () => {
    const checkAgentCliUpdatePrompt = vi.fn(async () => {})
    vi.stubGlobal('api', { ...window.api, agentCliAutoUpdate: { claimPrompt: vi.fn() } })
    useAppStore.setState({ settings: createGlobalSettingsFixture({}), checkAgentCliUpdatePrompt })
    const { unmount } = renderHook(() => useLocalAgentCliUpdateCheck())
    act(() => vi.advanceTimersByTime(15000))
    expect(checkAgentCliUpdatePrompt).toHaveBeenCalledOnce()
    act(() => {
      useAppStore.setState({
        settings: createGlobalSettingsFixture({ agentCliAutoUpdatePromptSeen: true })
      })
    })
    expect(vi.getTimerCount()).toBe(0)
    unmount()
    useAppStore.setState({
      settings: createGlobalSettingsFixture({
        agentCliUpdateMode: 'off',
        checkAgentCliUpdates: false,
        agentCliAutoUpdatePromptSeen: true
      })
    })
    renderHook(() => useLocalAgentCliUpdateCheck())
    expect(vi.getTimerCount()).toBe(0)
    expect(checkAgentCliUpdates).not.toHaveBeenCalled()
  })

  it('cancels quiet scheduling and drops the pending choice under managed auth', () => {
    const checkAgentCliUpdatePrompt = vi.fn(async () => {})
    vi.stubGlobal('api', { ...window.api, agentCliAutoUpdate: { claimPrompt: vi.fn() } })
    useAppStore.setState({ settings: createGlobalSettingsFixture({}), checkAgentCliUpdatePrompt })
    renderHook(() => useLocalAgentCliUpdateCheck())
    act(() =>
      useAppStore.setState({
        agentCliUpdatePromptPending: true,
        orcaProfileAuthStatus: {
          activeProfileId: 'a',
          configured: true,
          persistence: 'memory-only',
          state: 'local',
          managedGate: {
            managed: true,
            blocked: true,
            offlineGraceHours: 0,
            source: 'dev-override'
          }
        }
      })
    )
    expect(useAppStore.getState().agentCliUpdatePromptPending).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    act(() => vi.advanceTimersByTime(3600000))
    expect(checkAgentCliUpdatePrompt).not.toHaveBeenCalled()
  })

  it('checks after startup delay, rechecks hourly, and clears timers when disabled', () => {
    renderHook(() => useLocalAgentCliUpdateCheck())

    act(() => {
      vi.advanceTimersByTime(14_999)
    })
    expect(checkAgentCliUpdates).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(checkAgentCliUpdates).toHaveBeenCalledTimes(1)
    expect(checkAgentCliUpdates).toHaveBeenLastCalledWith({ kind: 'local' })

    act(() => {
      vi.advanceTimersByTime(60 * 60_000)
    })
    expect(checkAgentCliUpdates).toHaveBeenCalledTimes(2)

    act(() => {
      useAppStore.setState({
        settings: createGlobalSettingsFixture({ checkAgentCliUpdates: false })
      })
    })
    expect(clearAgentCliUpdates).toHaveBeenCalledTimes(1)

    act(() => {
      vi.advanceTimersByTime(2 * 60 * 60_000)
    })
    expect(checkAgentCliUpdates).toHaveBeenCalledTimes(2)
  })

  it('clears the periodic timer on unmount', () => {
    const { unmount } = renderHook(() => useLocalAgentCliUpdateCheck())

    act(() => {
      vi.advanceTimersByTime(15_000)
    })
    expect(checkAgentCliUpdates).toHaveBeenCalledTimes(1)

    unmount()

    act(() => {
      vi.advanceTimersByTime(2 * 60 * 60_000)
    })
    expect(checkAgentCliUpdates).toHaveBeenCalledTimes(1)
  })

  it.each(['off', 'remind', 'auto'] as const)(
    'evaluates fresh scheduled checks only in auto mode (%s)',
    (mode) => {
      const evaluate = vi.fn(async () => {})
      const onChanged = vi.fn(() => vi.fn())
      vi.stubGlobal('api', {
        ...window.api,
        agentCliAutoUpdate: { evaluate, onChanged, getState: async () => ({ status: 'idle' }) }
      })
      const check = vi.fn(async (_target: unknown, fresh?: () => void) => fresh?.())
      useAppStore.setState({
        settings: createGlobalSettingsFixture({
          agentCliUpdateMode: mode,
          checkAgentCliUpdates: mode !== 'off'
        }),
        checkAgentCliUpdates: check
      })
      renderHook(() => useLocalAgentCliUpdateCheck())
      act(() => {
        vi.advanceTimersByTime(15000 + 3600000)
      })
      expect(check).toHaveBeenCalledTimes(mode === 'off' ? 0 : 2)
      expect(evaluate).toHaveBeenCalledTimes(mode === 'auto' ? 2 : 0)
      expect(onChanged).toHaveBeenCalledTimes(mode === 'auto' ? 1 : 0)
    }
  )

  it('reuses the active follower across auto → remind → auto and settles once', () => {
    const listeners = new Set<(state: AgentCliAutoUpdateState) => void>()
    const onChanged = vi.fn((listener: (state: AgentCliAutoUpdateState) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    })
    vi.stubGlobal('api', {
      ...window.api,
      agentCliAutoUpdate: { onChanged, getState: async () => ({ status: 'idle' }) }
    })
    const select = (agentCliUpdateMode: 'auto' | 'remind') =>
      act(() => {
        useAppStore.setState({ settings: createGlobalSettingsFixture({ agentCliUpdateMode }) })
      })
    select('auto')
    const { unmount } = renderHook(() => useLocalAgentCliUpdateCheck())
    const publish = (status: 'running' | 'succeeded') =>
      act(() => {
        listeners.forEach((listener) =>
          listener({ agent: 'claude', targetVersion: '2.0.0', status })
        )
      })
    publish('running')
    select('remind')
    select('auto')
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(listeners.size).toBe(1)
    const settled = vi.fn()
    const stop = useAppStore.subscribe((state, prev) => {
      if (
        state.agentCliUpdates !== prev.agentCliUpdates &&
        state.agentCliUpdates.get('')?.updated?.claude
      ) {
        settled()
      }
    })
    publish('succeeded')
    stop()
    expect(settled).toHaveBeenCalledTimes(1)
    unmount()
    expect(listeners.size).toBe(0)
  })

  it('reflects automatic runs and failures in the local manual update list', () => {
    let publish: (state: AgentCliAutoUpdateState) => void = () => {}
    const unsubscribe = vi.fn()
    vi.stubGlobal('api', {
      ...window.api,
      agentCliAutoUpdate: {
        getState: async () => ({ status: 'idle' }),
        onChanged: (callback: typeof publish) => {
          publish = callback
          return unsubscribe
        }
      }
    })
    useAppStore.setState({ settings: createGlobalSettingsFixture({ agentCliUpdateMode: 'auto' }) })
    const { unmount } = renderHook(() => useLocalAgentCliUpdateCheck())
    const run = () => useAppStore.getState().agentCliUpdates.get('')?.runs.claude
    const release = { agent: 'claude', targetVersion: '2.0.0' } as const
    act(() => publish({ ...release, status: 'running' }))
    expect(run()?.phase).toBe('running')
    act(() => publish({ agent: 'claude', status: 'idle' }))
    expect(run()).toBeUndefined()
    expect(useAppStore.getState().agentCliUpdates.get('')?.updated?.claude).toBeUndefined()
    act(() => publish({ ...release, status: 'running' }))
    act(() => publish({ ...release, status: 'failed', detail: 'Update failed' }))
    expect(run()).toMatchObject({ phase: 'failed', output: 'Update failed' })
    act(() => publish({ ...release, status: 'succeeded' }))
    expect(run()).toBeUndefined()
    unmount()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })
})
