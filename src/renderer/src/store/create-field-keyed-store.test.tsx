// @vitest-environment happy-dom
import { StrictMode, type ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { create, type StoreApi, type UseBoundStore } from 'zustand'
import { createFieldKeyedStore, useFieldKeyedStoreValue } from './create-field-keyed-store'
import { useAppStore } from './index'
import {
  AppStateViewContext,
  useAppStateValue,
  type AppStateView
} from './retained-views/app-state-view'
import { useShallow } from './shallow'
import {
  installStoreListenerCensus,
  readStoreListenerCount
} from './diagnostics/store-listener-census'
import { acceptedAgentStatuses } from './slices/agent-status/status-ownership/accepted-agent-statuses'
import { selectTabBarAgentProjections } from '../components/tab-bar/model/tab-agent-types-by-tab-id'
import type { AppState } from './types'

type DemoState = {
  alpha: number
  beta: string
  flag: boolean
  optional?: number
  extra?: string
  nested: { count: number }
  incrementAlpha: () => void
}

function makeDemoStore(initialAlpha = 1) {
  return createFieldKeyedStore<DemoState>()((set) => ({
    alpha: initialAlpha,
    beta: 'a',
    flag: false,
    optional: 10,
    nested: { count: 0 },
    incrementAlpha: () => set((s) => ({ alpha: s.alpha + 1 }))
  }))
}

describe('createFieldKeyedStore invariants', () => {
  const initialAppState = useAppStore.getInitialState()

  afterEach(() => {
    useAppStore.setState(initialAppState, true)
  })

  it('preserves immutable previous snapshots and full plain-object reflection parity', () => {
    const store = makeDemoStore()
    const s0 = store.getState()
    expect(Object.getPrototypeOf(s0)).toBe(Object.prototype)
    expect(Object.keys(s0)).toEqual([
      'alpha',
      'beta',
      'flag',
      'optional',
      'nested',
      'incrementAlpha'
    ])
    expect(Object.hasOwn(s0, 'alpha')).toBe(true)
    expect(Object.hasOwn(s0, 'extra')).toBe(false)
    expect('alpha' in s0).toBe(true)
    expect({ ...s0 }.alpha).toBe(1)

    const seen: { prevAlpha: number; nextAlpha: number }[] = []
    store.subscribe((next, prev) => {
      seen.push({ prevAlpha: prev.alpha, nextAlpha: next.alpha })
    })

    s0.incrementAlpha()
    const s1 = store.getState()
    expect(s0.alpha).toBe(1)
    expect(s1.alpha).toBe(2)
    expect(seen).toEqual([{ prevAlpha: 1, nextAlpha: 2 }])

    expect(() => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verifying runtime Proxy trap rejects direct top-level mutation.
      ;(s1 as unknown as Record<string, unknown>).alpha = 99
    }).toThrow(TypeError)
    expect(Reflect.preventExtensions(s1)).toBe(false)
    expect(store.getState().alpha).toBe(2)
  })

  it('matches CopyDataProperties getter/deletion semantics, ECMAScript key ordering, and single initial getter evaluation', () => {
    let initReads = 0
    const initStore = createFieldKeyedStore<{ value: number }>()(() => ({
      get value() {
        initReads += 1
        return initReads
      }
    }))
    expect(initReads).toBe(1)
    expect(initStore.getState().value).toBe(1)

    const sym = Symbol('custom')
    const store = createFieldKeyedStore<Record<string | symbol, unknown>>()(() => ({
      a: 0,
      b: 1,
      [sym]: 'init'
    }))

    // Replacement key reordering notifies and updates Object.keys order
    let keyOrderNotifications = 0
    store.subscribe(() => {
      keyOrderNotifications += 1
    })
    store.setState({ b: 1, a: 0, [sym]: 'init' }, true)
    expect(keyOrderNotifications).toBe(1)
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

  it('supports replace=true with saved snapshots, key omission, and live re-entrant subscribe delivery', () => {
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
    expect('optional' in store.getState()).toBe(false)
    store.setState({ optional: 77 })
    expect(Object.keys(store.getState()).at(-1)).toBe('optional')

    // Re-entrant write inside an earlier subscribe listener delivers latest state to later listeners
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

  it('handles switching between field-keyed and stock Zustand stores, switching between field-keyed stores, zero-key, WeakMap-memoized, and snapshot-container selectors', () => {
    const first = makeDemoStore(1)
    const second = makeDemoStore(70)
    const stock = create<DemoState>(() => ({
      alpha: 500,
      beta: 'z',
      flag: false,
      nested: { count: 0 },
      incrementAlpha: () => undefined
    }))

    // Switching AppStateViewContext between live useAppStore and a stock Zustand retained view never violates React hook order
    const retainedView = create<AppState>(() => ({
      ...useAppStore.getState(),
      activeRepoId: 'retained-repo'
    }))
    let activeView: AppStateView = useAppStore
    const viewWrapper = ({ children }: { children: ReactNode }) => (
      <AppStateViewContext.Provider value={activeView}>{children}</AppStateViewContext.Provider>
    )
    const viewHook = renderHook(() => useAppStateValue((s) => s.activeRepoId), {
      wrapper: viewWrapper
    })
    expect(viewHook.result.current).toBeNull()
    activeView = retainedView
    viewHook.rerender()
    expect(viewHook.result.current).toBe('retained-repo')
    activeView = useAppStore
    viewHook.rerender()
    act(() => useAppStore.setState({ activeRepoId: 'live-repo' }))
    expect(viewHook.result.current).toBe('live-repo')
    viewHook.unmount()

    // Switching directly between two field-keyed stores and via useFieldKeyedStoreValue rebinds cleanly
    const switched = renderHook(
      ({ useStore }: { useStore: UseBoundStore<StoreApi<DemoState>> }) =>
        useFieldKeyedStoreValue(useStore, (s) => s.alpha),
      { initialProps: { useStore: first } }
    )
    expect(switched.result.current).toBe(1)
    switched.rerender({ useStore: stock })
    expect(switched.result.current).toBe(500)
    switched.rerender({ useStore: second })
    expect(switched.result.current).toBe(70)
    act(() => second.setState({ alpha: 80 }))
    expect(switched.result.current).toBe(80)
    act(() => first.setState({ alpha: 999 }))
    expect(switched.result.current).toBe(80)
    switched.unmount()

    const directSwitch = renderHook(
      ({ useStore }: { useStore: UseBoundStore<StoreApi<DemoState>> }) => useStore((s) => s.alpha),
      { initialProps: { useStore: first } }
    )
    expect(directSwitch.result.current).toBe(999)
    directSwitch.rerender({ useStore: second })
    expect(directSwitch.result.current).toBe(80)
    act(() => second.setState({ alpha: 81 }))
    expect(directSwitch.result.current).toBe(81)
    directSwitch.unmount()

    // Zero-key external counter selector wakes on store write
    let externalGen = 0
    const zeroKeyHook = renderHook(() => first(() => externalGen))
    expect(zeroKeyHook.result.current).toBe(0)
    externalGen = 1
    act(() => first.setState({ beta: 'gen-1' }))
    expect(zeroKeyHook.result.current).toBe(1)
    zeroKeyHook.unmount()

    // WeakMap-memoized selector never loses reactivity on cache hit
    const memo = new WeakMap<DemoState, number>()
    const selectMemo = (s: DemoState): number => {
      if (!memo.has(s)) {
        memo.set(s, s.alpha)
      }
      return memo.get(s)!
    }
    const memo1 = renderHook(() => first(selectMemo), { wrapper: StrictMode })
    const memo2 = renderHook(() => first(selectMemo), { wrapper: StrictMode })
    act(() => first.setState({ alpha: 123 }))
    expect(memo1.result.current).toBe(123)
    expect(memo2.result.current).toBe(123)
    memo1.unmount()
    memo2.unmount()

    // Selector exposing snapshot inside useShallow container stays fresh on unrelated field writes
    const containerHook = renderHook(() =>
      first(useShallow((s) => ({ snapshot: s, beta: s.beta })))
    )
    act(() => first.setState({ alpha: 321 }))
    expect(containerHook.result.current.snapshot.alpha).toBe(321)
    containerHook.unmount()
  })

  it('keeps status-transaction atomicity and live agent-projection reactivity across getter throws, re-entrant writes, and layout/tab changes', () => {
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

    // Re-entrant getter on replace=true must NOT lose the outer agentStatusByPaneKey commit
    const beforeReentrant = useAppStore.getState()
    useAppStore.setState(
      {
        ...beforeReentrant,
        agentStatusByPaneKey: acceptedAgentStatuses([[paneKey, entry]]),
        get sortEpoch() {
          useAppStore.setState({ activeRepoId: 'inner-repo' })
          return beforeReentrant.sortEpoch + 1
        }
      },
      true
    )
    expect(useAppStore.getState().agentStatusByPaneKey.has(paneKey)).toBe(true)

    // Re-entrant partial getter changing runtimeEnvironments keeps pairedDeviceIdByEnvironmentId synced
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal environment fixture supplying id and pairedDeviceId read by stagePairedDeviceIds.
    const envStub = {
      id: 'env-reentrant',
      pairedDeviceId: 'dev-1'
    } as unknown as AppState['runtimeEnvironments'][number]
    useAppStore.setState({
      get activeWorktreeId() {
        useAppStore.setState({ runtimeEnvironments: [envStub] })
        return 'wt-outer'
      }
    })
    expect(
      useAppStore.getState().pairedDeviceIdByEnvironmentId.resolve().get('env-reentrant')
    ).toBe('dev-1')

    // Agent projection revision advances via terminalLayoutsByTabId wake hooks subscribed only to agentStatusByPaneKey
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
    const revBefore = projHook.result.current.revision ?? 0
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
    const liveTabBar = useAppStore.getState().agentStatusByPaneKey.projection.tabBar()
    expect(liveTabBar.revision).toBeGreaterThan(revBefore)
    expect(projHook.result.current.revision).toBe(liveTabBar.revision)
    expect(projHook.result.current.tabAgentTypesByTabId['tab-tx']).toBe('codex')
    projHook.unmount()
  })

  it('tracks both wildcard subscribe and React hook listeners in store listener census', () => {
    const store = createFieldKeyedStore<{ count: number }>()((_set, _get, api) => {
      installStoreListenerCensus(api)
      return { count: 0 }
    })
    expect(readStoreListenerCount()).toBe(0)

    const unsub = store.subscribe(() => undefined)
    expect(readStoreListenerCount()).toBe(1)

    const hook = renderHook(() => store((s) => s.count))
    expect(readStoreListenerCount()).toBe(2)

    hook.unmount()
    expect(readStoreListenerCount()).toBe(1)

    unsub()
    expect(readStoreListenerCount()).toBe(0)
  })
})
