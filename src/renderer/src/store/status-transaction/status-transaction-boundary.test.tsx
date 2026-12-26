// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '../index'
import { useShallow } from '../shallow'
import { acceptedAgentStatuses } from '../slices/agent-status/status-ownership/accepted-agent-statuses'
import { stageHostStatuses } from '../slices/runtime-status/host-status-transaction-draft'
import { selectTabBarAgentProjections } from '../../components/tab-bar/model/tab-agent-types-by-tab-id'
import type { AppState } from '../types'

describe('withStatusTransaction invariants', () => {
  const initialAppState = useAppStore.getInitialState()

  afterEach(() => {
    useAppStore.setState(initialAppState, true)
  })

  it('preserves status-transaction atomicity, re-entrant consistency, projection-only publishes, and keyed observer isolation', () => {
    const paneKey = 'tab-tx:leaf-1'
    const entry = {
      paneKey,
      state: 'done' as const,
      prompt: 'test',
      agentType: 'claude' as const,
      updatedAt: 1_700_000_000_000,
      stateStartedAt: 1_700_000_000_000,
      stateHistory: []
    }

    // Throwing getter on replace=true must NOT commit live agentStatusByPaneKey
    const beforeThrow = useAppStore.getState()
    const draft = beforeThrow.agentStatusByPaneKey.replace([[paneKey, entry]])
    expect(() => {
      useAppStore.setState(
        {
          ...beforeThrow,
          agentStatusByPaneKey: draft,
          get activeRepoId(): string | null {
            throw new Error('replacement read failed')
          }
        },
        true
      )
    }).toThrow('replacement read failed')
    expect(useAppStore.getState()).toBe(beforeThrow)
    expect(beforeThrow.agentStatusByPaneKey.has(paneKey)).toBe(false)

    // Projection-only full resync still notifies root subscribers, hooks, and agentStatusByPaneKey keyed observers
    let keyedAgentNotices = 0
    const unsubKeyedAgent = useAppStore.subscribeKeys(['agentStatusByPaneKey'], () => {
      keyedAgentNotices += 1
    })
    const cursorHook = renderHook(() =>
      useAppStore((s) => s.agentStatusByPaneKey.projection.changeCursor())
    )
    try {
      const cursorBefore = cursorHook.result.current
      act(() => {
        useAppStore.setState({ agentStatusByPaneKey: acceptedAgentStatuses() })
      })
      expect(cursorHook.result.current).toBeGreaterThan(cursorBefore)
      expect(keyedAgentNotices).toBe(1)
    } finally {
      cursorHook.unmount()
      unsubKeyedAgent()
    }

    // Re-entrant host status write keeps pairedDeviceIdByEnvironmentId consistent with surviving statuses
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal environment fixtures for pairedDeviceId reconciliation.
    const envA = {
      id: 'env-a',
      pairedDeviceId: 'catalog-a'
    } as unknown as AppState['runtimeEnvironments'][number]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal environment fixtures for pairedDeviceId reconciliation.
    const envB = {
      id: 'env-b',
      pairedDeviceId: 'catalog-b'
    } as unknown as AppState['runtimeEnvironments'][number]
    useAppStore.setState({ runtimeEnvironments: [envA, envB] })
    expect(useAppStore.getState().pairedDeviceIdByEnvironmentId.resolve().get('env-b')).toBe(
      'catalog-b'
    )
    useAppStore.setState((s) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime status stub carrying pairedDeviceId.
      const statusA = { status: { pairedDeviceId: 'live-a' } } as unknown as NonNullable<
        ReturnType<AppState['runtimeStatusByEnvironmentId']['get']>
      >
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime status stub carrying pairedDeviceId.
      const statusB = { status: { pairedDeviceId: 'live-b' } } as unknown as NonNullable<
        ReturnType<AppState['runtimeStatusByEnvironmentId']['get']>
      >
      const patch = stageHostStatuses(s, [['env-a', statusA]], { sortEpoch: s.sortEpoch + 1 })
      useAppStore.setState((inner) =>
        stageHostStatuses(inner, [['env-b', statusB]], { sortEpoch: inner.sortEpoch + 1 })
      )
      return patch
    })
    expect(useAppStore.getState().runtimeStatusByEnvironmentId.has('env-b')).toBe(false)
    expect(useAppStore.getState().pairedDeviceIdByEnvironmentId.resolve().get('env-b')).toBe(
      'catalog-b'
    )

    // Re-entrant store write inside a merge partial getter is preserved rather than clobbered
    useAppStore.setState({
      get sortEpoch() {
        useAppStore.setState({ activeRepoId: 'nested-in-getter' })
        return useAppStore.getState().sortEpoch + 1
      }
    })
    expect(useAppStore.getState().activeRepoId).toBe('nested-in-getter')

    // Live tab-bar agent projection updates when terminalLayoutsByTabId switches active leaf
    useAppStore.getState().setAgentStatus('tab-tx:leaf-1', {
      state: 'working',
      prompt: 'one',
      agentType: 'claude'
    })
    useAppStore.getState().setAgentStatus('tab-tx:leaf-2', {
      state: 'working',
      prompt: 'two',
      agentType: 'codex'
    })
    const projHook = renderHook(() =>
      useAppStore(useShallow((s) => selectTabBarAgentProjections(s)))
    )
    try {
      act(() => {
        useAppStore.setState((s) => ({
          terminalLayoutsByTabId: {
            ...s.terminalLayoutsByTabId,
            'tab-tx': {
              root: {
                type: 'split',
                direction: 'vertical',
                ratio: 0.5,
                first: { type: 'leaf', leafId: 'leaf-1' },
                second: { type: 'leaf', leafId: 'leaf-2' }
              },
              activeLeafId: 'leaf-2',
              expandedLeafId: null
            }
          }
        }))
      })
      expect(projHook.result.current.tabAgentTypesByTabId['tab-tx']).toBe('codex')
    } finally {
      projHook.unmount()
    }

    // Throwing subscribeKeys observer must be isolated so later keyed observers still run
    let secondKeyedCalls = 0
    const unsubThrow = useAppStore.subscribeKeys(['sortEpoch'], () => {
      throw new Error('keyed observer failure')
    })
    const unsubSecond = useAppStore.subscribeKeys(['sortEpoch'], () => {
      secondKeyedCalls += 1
    })
    try {
      useAppStore.setState((s) => ({ sortEpoch: s.sortEpoch + 1 }))
      expect(secondKeyedCalls).toBe(1)
    } finally {
      unsubThrow()
      unsubSecond()
    }
  })
})
