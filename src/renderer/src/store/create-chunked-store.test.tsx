// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { create, type StoreApi, type UseBoundStore } from 'zustand'
import { createChunkedStore } from './create-chunked-store'
import { useAppStore } from './index'
import { useShallow } from './shallow'
import { acceptedAgentStatuses } from './slices/agent-status/status-ownership/accepted-agent-statuses'
import { stageHostStatuses } from './slices/runtime-status/host-status-transaction-draft'
import { selectTabBarAgentProjections } from '../components/tab-bar/model/tab-agent-types-by-tab-id'
import type { AppState } from './types'

type DemoState = {
  alpha: number
  beta: string
  optional?: number
  extra?: string
  arr: number[]
  incrementAlpha: () => void
}

function makeDemoStore(initialAlpha = 1) {
  return createChunkedStore<DemoState>()((set) => ({
    alpha: initialAlpha,
    beta: 'a',
    optional: 10,
    arr: [1, 2],
    incrementAlpha: () => set((s) => ({ alpha: s.alpha + 1 }))
  }))
}

describe('createChunkedStore invariants', () => {
  const initialAppState = useAppStore.getInitialState()

  afterEach(() => {
    useAppStore.setState(initialAppState, true)
  })

  it('preserves immutable previous snapshots, Proxy read-only traps, and ECMAScript key/getter semantics', () => {
    let initReads = 0
    const initStore = createChunkedStore<{ value: number }>()(() => ({
      get value() {
        initReads += 1
        return initReads
      }
    }))
    expect(initReads).toBe(1)
    expect(initStore.getState().value).toBe(1)

    const sym = Symbol('custom')
    const store = createChunkedStore<Record<string | symbol, unknown>>()(() => ({
      a: 0,
      b: 1,
      [sym]: 'init'
    }))
    const s0 = store.getState()
    expect(Object.getPrototypeOf(s0)).toBe(Object.prototype)
    expect(Object.keys(s0)).toEqual(['a', 'b'])
    expect(() => {
      s0.a = 99
    }).toThrow(TypeError)
    expect(Reflect.preventExtensions(s0)).toBe(false)

    // Replacement key reordering notifies and updates Object.keys order
    let notifications = 0
    store.subscribe(() => {
      notifications += 1
    })
    store.setState({ b: 1, a: 0, [sym]: 'init' }, true)
    expect(notifications).toBe(1)
    expect(Object.keys(store.getState())).toEqual(['b', 'a'])

    // Integer index keys sort numerically ahead of non-index string keys
    store.setState({ '10': 10, '2': 2 })
    expect(Object.keys(store.getState())).toEqual(['2', '10', 'b', 'a'])

    // Getter-driven property deletion follows CopyDataProperties and preserves existing value
    const deletingPatch: Record<string, unknown> = {
      get a() {
        delete this.b
        return 99
      },
      b: 3
    }
    store.setState(deletingPatch)
    expect(store.getState().a).toBe(99)
    expect(store.getState().b).toBe(1)
    expect(s0.a).toBe(0)

    // Own __proto__ getter is read once without prototype pollution
    let protoReads = 0
    const protoPatch = Object.defineProperty(Object.create(null), '__proto__', {
      enumerable: true,
      get() {
        protoReads += 1
        return 'proto-data'
      }
    })
    protoPatch[sym] = 'updated'
    store.setState(protoPatch)
    expect(protoReads).toBe(1)
    expect(Object.getPrototypeOf(store.getState())).toBe(Object.prototype)
    expect(store.getState()['__proto__']).toBe('proto-data')
    expect(store.getState()[sym]).toBe('updated')
  })

  it('maintains React hook parity with stock Zustand across direct store switches, partial memoization, array getters, and standalone re-entrant replace getters', () => {
    const first = makeDemoStore(1)
    const second = makeDemoStore(70)
    const stock = create<DemoState>(() => ({
      alpha: 500,
      beta: 'z',
      arr: [],
      incrementAlpha: () => undefined
    }))

    // Direct bound-store switching between createChunkedStore and stock Zustand never violates hook order
    const initialStore: UseBoundStore<StoreApi<DemoState>> = first
    const switched = renderHook(
      ({ useStore }: { useStore: UseBoundStore<StoreApi<DemoState>> }) => useStore((s) => s.alpha),
      { initialProps: { useStore: initialStore } }
    )
    expect(switched.result.current).toBe(1)
    switched.rerender({ useStore: stock })
    expect(switched.result.current).toBe(500)
    switched.rerender({ useStore: second })
    expect(switched.result.current).toBe(70)
    act(() => second.setState({ alpha: 80 }))
    expect(switched.result.current).toBe(80)
    switched.unmount()

    // Partially memoized selector (reads one field + WeakMap-cached second field) stays reactive
    const memo = new WeakMap<DemoState, number>()
    const readAlpha = (s: DemoState): number => {
      if (!memo.has(s)) {
        memo.set(s, s.alpha)
      }
      return memo.get(s)!
    }
    const partialMemo = renderHook(() => first((s) => `${s.beta}:${readAlpha(s)}`))
    expect(partialMemo.result.current).toBe('a:1')
    act(() => first.setState({ alpha: 42 }))
    expect(partialMemo.result.current).toBe('a:42')
    partialMemo.unmount()

    // Selecting an array with a throwing index getter never triggers the getter
    const arrWithThrowingGetter: number[] = []
    Object.defineProperty(arrWithThrowingGetter, '0', {
      enumerable: true,
      get() {
        throw new Error('unexpected array getter read')
      }
    })
    first.setState({ arr: arrWithThrowingGetter })
    const arrHook = renderHook(() => first((s) => s.arr))
    expect(arrHook.result.current).toBe(arrWithThrowingGetter)
    arrHook.unmount()

    // Standalone re-entrant replacement getter stays consistent between store and React
    const standalone = createChunkedStore<{ a: number; b: number }>()(() => ({ a: 0, b: 0 }))
    const bHook = renderHook(() => standalone((s) => s.b))
    expect(bHook.result.current).toBe(0)
    act(() => {
      standalone.setState(
        {
          get a() {
            standalone.setState({ b: 1 })
            return 1
          },
          b: 0
        },
        true
      )
    })
    expect(standalone.getState().b).toBe(0)
    expect(bHook.result.current).toBe(0)
    bHook.unmount()
  })

  it('delivers live state to later subscribe listeners on re-entrant writes and supports replace=true key omission', () => {
    const store = makeDemoStore()
    const initial = store.getInitialState()
    store.setState({ alpha: 42, extra: 'dynamic' })
    store.setState(initial, true)
    expect(store.getState()).toBe(initial)
    expect(Object.hasOwn(store.getState(), 'extra')).toBe(false)

    const { optional: _omitted, ...withoutOptional } = { ...initial }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verifying replace=true key omission semantics.
    store.setState(withoutOptional as DemoState, true)
    expect(Object.hasOwn(store.getState(), 'optional')).toBe(false)
    store.setState({ optional: 77 })
    expect(Object.keys(store.getState()).at(-1)).toBe('optional')

    const observed: number[] = []
    const unsub1 = store.subscribe((s) => {
      if (s.alpha === 5) {
        store.setState({ alpha: 6 })
      }
    })
    const unsub2 = store.subscribe((s) => {
      observed.push(s.alpha)
    })
    store.setState({ alpha: 5 })
    expect(observed).toEqual([6, 6])
    unsub1()
    unsub2()
  })

  it('preserves status-transaction atomicity, re-entrant consistency, projection-only commits, and agent revision monotonicity', () => {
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

    // Projection-only full resync still notifies root subscribers and hooks
    const cursorHook = renderHook(() =>
      useAppStore((s) => s.agentStatusByPaneKey.projection.changeCursor())
    )
    const cursorBefore = cursorHook.result.current
    act(() => {
      useAppStore.setState({ agentStatusByPaneKey: acceptedAgentStatuses() })
    })
    expect(cursorHook.result.current).toBeGreaterThan(cursorBefore)
    cursorHook.unmount()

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

    // Same-owner outer draft surviving a re-entrant commit preserves monotonic sessionRevision
    const baseRev = useAppStore.getState().agentStatusByPaneKey.sessionRevision
    const outerDraft = useAppStore.getState().agentStatusByPaneKey.replace([
      [
        'tab-rev:outer',
        {
          ...entry,
          paneKey: 'tab-rev:outer',
          providerSession: { id: 'sess-outer', key: 'session_id' as const }
        }
      ]
    ])
    useAppStore.setState(
      {
        ...useAppStore.getState(),
        agentStatusByPaneKey: outerDraft,
        get sortEpoch() {
          const innerDraft = useAppStore.getState().agentStatusByPaneKey.replace([
            [
              'tab-rev:inner',
              {
                ...entry,
                paneKey: 'tab-rev:inner',
                providerSession: {
                  id: 'sess-inner',
                  key: 'session_id' as const
                }
              }
            ]
          ])
          useAppStore.setState({ agentStatusByPaneKey: innerDraft })
          return useAppStore.getState().sortEpoch + 1
        }
      },
      true
    )
    expect(useAppStore.getState().agentStatusByPaneKey.sessionRevision).toBe(baseRev + 2)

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
    projHook.unmount()

    // Stale committed same-owner handle passed alongside a re-entrant getter never rolls back sessionRevision
    const staleHandle = useAppStore.getState().agentStatusByPaneKey
    const revBeforeStale = staleHandle.sessionRevision
    useAppStore.setState({
      agentStatusByPaneKey: staleHandle,
      get activeRepoId() {
        const innerDraft = useAppStore.getState().agentStatusByPaneKey.replace([
          [
            'tab-rev:stale-inner',
            {
              ...entry,
              paneKey: 'tab-rev:stale-inner',
              providerSession: { id: 'sess-stale-inner', key: 'session_id' as const }
            }
          ]
        ])
        useAppStore.setState({ agentStatusByPaneKey: innerDraft })
        return useAppStore.getState().activeRepoId
      }
    })
    expect(useAppStore.getState().agentStatusByPaneKey.sessionRevision).toBe(revBeforeStale + 1)

    // Re-entrant layout switch inside a getter during projection publication reconciles tab-bar agent projection (valid UUID leaf IDs)
    const leafA = '11111111-1111-4111-8111-111111111111'
    const leafB = '22222222-2222-4222-8222-222222222222'
    useAppStore.setState((s) => ({
      terminalLayoutsByTabId: {
        ...s.terminalLayoutsByTabId,
        'tab-reconcile': {
          root: {
            type: 'split',
            direction: 'vertical',
            ratio: 0.5,
            first: { type: 'leaf', leafId: leafA },
            second: { type: 'leaf', leafId: leafB }
          },
          activeLeafId: leafA,
          expandedLeafId: null
        }
      }
    }))
    useAppStore.getState().setAgentStatus(`tab-reconcile:${leafB}`, {
      state: 'working',
      prompt: 'b',
      agentType: 'codex'
    })
    let agentTypeReads = 0
    let getterReentered = false
    const entryWithReentrantGetter = {
      ...entry,
      paneKey: `tab-reconcile:${leafA}`,
      get agentType(): 'claude' {
        agentTypeReads += 1
        if (!getterReentered && agentTypeReads >= 2) {
          getterReentered = true
          useAppStore.setState((s) => ({
            terminalLayoutsByTabId: {
              ...s.terminalLayoutsByTabId,
              'tab-reconcile': {
                ...s.terminalLayoutsByTabId['tab-reconcile'],
                activeLeafId: leafB
              }
            }
          }))
        }
        return 'claude'
      }
    }
    const reconcileDraft = useAppStore
      .getState()
      .agentStatusByPaneKey.replace([[`tab-reconcile:${leafA}`, entryWithReentrantGetter]])
    useAppStore.setState({ agentStatusByPaneKey: reconcileDraft })
    expect(getterReentered).toBe(true)
    expect(useAppStore.getState().terminalLayoutsByTabId['tab-reconcile']?.activeLeafId).toBe(leafB)
    expect(
      useAppStore.getState().agentStatusByPaneKey.projection.tabBar().tabAgentTypesByTabId[
        'tab-reconcile'
      ]
    ).toBe('codex')

    // Re-entrant unrelated write during commit preserves newly committed sessionRevision, changed session tabs, and defers pane notifications until rows commit
    for (const replaceMode of [false, true] as const) {
      const paneKey = replaceMode
        ? 'tab-sess-replace:33333333-3333-4333-8333-333333333333'
        : 'tab-sess-merge:44444444-4444-4444-8444-444444444444'
      const tabId = replaceMode ? 'tab-sess-replace' : 'tab-sess-merge'
      const beforeState = useAppStore.getState()
      const beforeRev = beforeState.agentStatusByPaneKey.sessionRevision
      const observedPresentOnNotify: boolean[] = []
      const unsubPane = beforeState.agentStatusByPaneKey.subscribe(paneKey, () => {
        observedPresentOnNotify.push(useAppStore.getState().agentStatusByPaneKey.has(paneKey))
      })
      try {
        let reads = 0
        let nestedFired = false
        const sessionEntry = {
          ...entry,
          paneKey,
          providerSession: { id: `sess-${tabId}`, key: 'session_id' as const },
          get agentType(): 'claude' {
            reads += 1
            if (!nestedFired && reads >= 2) {
              nestedFired = true
              useAppStore.setState((s) => ({ sortEpoch: s.sortEpoch + 1 }))
            }
            return 'claude'
          }
        }
        const sessionDraft = beforeState.agentStatusByPaneKey.replace([[paneKey, sessionEntry]])
        if (replaceMode) {
          useAppStore.setState({ ...beforeState, agentStatusByPaneKey: sessionDraft }, true)
        } else {
          useAppStore.setState({ agentStatusByPaneKey: sessionDraft })
        }
        expect(nestedFired).toBe(true)
        const afterStatuses = useAppStore.getState().agentStatusByPaneKey
        expect(afterStatuses.has(paneKey)).toBe(true)
        expect(afterStatuses.sessionRevision).toBe(beforeRev + 1)
        const changedTabs = afterStatuses.sessionTabChangesSince(beforeState.agentStatusByPaneKey)
        expect(changedTabs?.has(tabId)).toBe(true)
        expect(observedPresentOnNotify.length).toBeGreaterThanOrEqual(1)
        expect(observedPresentOnNotify.every(Boolean)).toBe(true)
      } finally {
        unsubPane()
      }
    }

    // Exhausting reconciliation retries throws instead of silently clobbering pairedDeviceIdByEnvironmentId with stale pairings
    const retryPaneKey = 'tab-retry-cap:55555555-5555-4555-8555-555555555555'
    let retryReads = 0
    let retryWrites = 0
    const retryEntry = {
      ...entry,
      paneKey: retryPaneKey,
      get agentType(): 'claude' {
        retryReads += 1
        // Skip initial staging read, then keep re-entering during commit/reconciliation until the retry cap aborts.
        if (retryReads >= 2 && retryWrites < 40) {
          retryWrites += 1
          const deviceId = `device-${retryWrites}`
          useAppStore.setState({
            runtimeEnvironments: [
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime environment fixture for pairing slot verification.
              {
                id: 'env-retry',
                name: 'Retry Host',
                pairedDeviceId: deviceId
              } as unknown as AppState['runtimeEnvironments'][number]
            ]
          })
        }
        return 'claude'
      }
    }
    const retryDraft = useAppStore
      .getState()
      .agentStatusByPaneKey.replace([[retryPaneKey, retryEntry]])
    expect(() => {
      useAppStore.setState({ agentStatusByPaneKey: retryDraft })
    }).toThrow(/reconciliation exceeded maximum re-entrant retries/)
    expect(retryWrites).toBeGreaterThanOrEqual(9)
    expect(useAppStore.getState().runtimeEnvironments[0]?.pairedDeviceId).toBe(
      `device-${retryWrites}`
    )
    expect(useAppStore.getState().pairedDeviceIdByEnvironmentId.resolve().get('env-retry')).toBe(
      `device-${retryWrites}`
    )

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
