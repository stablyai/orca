// @vitest-environment happy-dom

import {
  connectedRuntimeStatus,
  publicRuntimeEnvironment
} from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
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
      expect(evaluate).toHaveBeenCalledTimes(mode === 'auto' ? 3 : 0)
      expect(onChanged).toHaveBeenCalledTimes(mode === 'auto' ? 1 : 0)
    }
  )

  it('evaluates local auto consent even if a recent reminder suppresses the next check', async () => {
    const evaluate = vi.fn(async () => [])
    vi.stubGlobal('api', {
      ...window.api,
      agentCliAutoUpdate: {
        evaluate,
        onChanged: () => vi.fn(),
        getState: async () => ({ status: 'idle' })
      }
    })
    renderHook(() => useLocalAgentCliUpdateCheck())
    act(() => {
      vi.advanceTimersByTime(15000)
    })
    expect(checkAgentCliUpdates).toHaveBeenCalledTimes(1)
    act(() =>
      useAppStore.setState({
        settings: createGlobalSettingsFixture({
          agentCliUpdateMode: 'auto',
          agentCliAutoUpdateScope: 'local'
        })
      })
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(evaluate).toHaveBeenCalledWith([])
  })

  it('scans once after a status burst and skips unchanged identities', async () => {
    const catalog = [publicRuntimeEnvironment({ id: 'a' })]
    const scan = vi.spyOn(catalog, 'flatMap')
    const evaluate = vi.fn(async () => [])
    vi.stubGlobal('api', {
      ...window.api,
      agentCliAutoUpdate: {
        evaluate,
        onChanged: () => vi.fn(),
        getState: async () => ({ status: 'idle' })
      }
    })
    useAppStore.setState({
      runtimeEnvironments: catalog,
      settings: createGlobalSettingsFixture({
        agentCliUpdateMode: 'auto',
        agentCliAutoUpdateScope: 'connected'
      })
    })
    renderHook(() => useLocalAgentCliUpdateCheck())
    const burst = () => {
      for (let i = 0; i < 20; i++) {
        useAppStore.setState({
          runtimeStatusByEnvironmentId: new Map([['a', connectedRuntimeStatus('r', 1)]])
        })
      }
    }
    act(burst)
    expect(scan).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(scan).toHaveBeenCalledTimes(1)
    act(burst)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(scan).toHaveBeenCalledTimes(2)
    expect(evaluate).toHaveBeenCalledTimes(1)
  })

  it.each([1, 2])(
    'only retains results for the current connection generation %i',
    async (generation) => {
      const host = publicRuntimeEnvironment({ id: 'a', runtimeId: 'r' })
      const publish = (n: number) => {
        const entry = connectedRuntimeStatus('r', n)
        useAppStore.setState({
          runtimeStatusByEnvironmentId: new Map([
            [
              'a',
              {
                ...entry,
                snapshot: {
                  environmentId: 'a',
                  pairingRevision: 1,
                  sequence: n,
                  checkedAt: 1,
                  status: entry.status,
                  verification: 'verified',
                  transport: 'ready'
                }
              }
            ]
          ])
        })
      }
      const evaluate = vi.fn(async (hosts) => {
        publish(generation)
        return hosts.map((h: object) => ({
          ...h,
          outcome: 'succeeded',
          offers: { updates: [], current: ['claude'] }
        }))
      })
      vi.stubGlobal('api', {
        ...window.api,
        agentCliAutoUpdate: {
          evaluate,
          onChanged: () => vi.fn(),
          getState: async () => ({ status: 'idle' })
        }
      })
      useAppStore.setState({
        agentCliUpdates: new Map([
          [
            'a',
            { updates: [], runs: { claude: { phase: 'failed', output: 'failed', finishedAt: 1 } } }
          ]
        ]),
        runtimeEnvironments: [host],
        settings: createGlobalSettingsFixture({
          agentCliUpdateMode: 'auto',
          agentCliAutoUpdateScope: 'connected'
        })
      })
      publish(1)
      renderHook(() => useLocalAgentCliUpdateCheck())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(501)
      })
      expect(evaluate).toHaveBeenCalledWith([
        { environmentId: 'a', runtimeId: 'r', connectionGeneration: 1, pairingRevision: 1 }
      ])
      expect(useAppStore.getState().agentCliBatch).toHaveLength(generation === 1 ? 1 : 0)
      expect(useAppStore.getState().agentCliUpdates.get('a')?.runs.claude?.phase).toBe(
        generation === 1 ? undefined : 'failed'
      )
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
    act(() => publish({ ...release, status: 'failed', detail: 'Update failed' }))
    expect(run()).toMatchObject({ phase: 'failed', output: 'Update failed' })
    act(() => publish({ ...release, status: 'succeeded' }))
    expect(run()).toBeUndefined()
    unmount()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })
})
