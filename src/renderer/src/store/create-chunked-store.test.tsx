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
    }).toThrow(/staging exceeded maximum re-entrant retries/)
    expect(retryWrites).toBeGreaterThanOrEqual(9)
    expect(useAppStore.getState().agentStatusByPaneKey.has(retryPaneKey)).toBe(false)
    expect(useAppStore.getState().runtimeEnvironments[0]?.pairedDeviceId).toBe(
      `device-${retryWrites}`
    )
    expect(useAppStore.getState().pairedDeviceIdByEnvironmentId.resolve().get('env-retry')).toBe(
      `device-${retryWrites}`
    )

    // Throwing outer staging after a nested status commit never exposes uncommitted outer projection to root subscribers
    const nestedKey = 'tab-throw-nested:66666666-6666-4666-8666-666666666666'
    const rejectedKey = 'tab-throw-outer:77777777-7777-4777-8777-777777777777'
    let nestedNotifies = 0
    const rootObservedRejectedDuringNested: boolean[] = []
    const unsubNested = useAppStore.getState().agentStatusByPaneKey.subscribe(nestedKey, () => {
      nestedNotifies += 1
    })
    const unsubRootCheck = useAppStore.subscribe((state) => {
      rootObservedRejectedDuringNested.push(
        Object.keys(state.agentStatusByPaneKey.projection.terminalLeafAgentTypes('tab-throw-outer'))
          .length > 0
      )
    })
    try {
      let throwReads = 0
      const throwingEntry = {
        ...entry,
        paneKey: rejectedKey,
        get agentType(): 'claude' {
          throwReads += 1
          if (throwReads >= 2) {
            useAppStore.getState().setAgentStatus(nestedKey, {
              state: 'working',
              prompt: 'nested-ok',
              agentType: 'codex'
            })
            throw new Error('outer projection boom')
          }
          return 'claude'
        }
      }
      const throwingDraft = useAppStore
        .getState()
        .agentStatusByPaneKey.replace([[rejectedKey, throwingEntry]])
      expect(() => {
        useAppStore.setState({ agentStatusByPaneKey: throwingDraft })
      }).toThrow('outer projection boom')
      expect(useAppStore.getState().agentStatusByPaneKey.has(nestedKey)).toBe(true)
      expect(useAppStore.getState().agentStatusByPaneKey.has(rejectedKey)).toBe(false)
      expect(nestedNotifies).toBeGreaterThanOrEqual(1)
      expect(rootObservedRejectedDuringNested.every((seen) => !seen)).toBe(true)
      expect(
        useAppStore
          .getState()
          .agentStatusByPaneKey.projection.terminalLeafAgentTypes('tab-throw-outer')
      ).toEqual({})
    } finally {
      unsubRootCheck()
      unsubNested()
    }

    // Foreign-owner replace=true keeps full-replacement semantics when a getter inserts another pane during staging
    const foreignKeyA = 'tab-foreign:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const foreignKeyB = 'tab-foreign:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    let foreignInsertedB = false
    const foreignEntryA = {
      ...entry,
      paneKey: foreignKeyA,
      get agentType(): 'claude' {
        if (!foreignInsertedB) {
          foreignInsertedB = true
          useAppStore.getState().setAgentStatus(foreignKeyB, {
            state: 'working',
            prompt: 'b-during-stage',
            agentType: 'codex'
          })
        }
        return 'claude'
      }
    }
    const foreignReplacement = acceptedAgentStatuses([[foreignKeyA, foreignEntryA]])
    useAppStore.setState(
      { ...useAppStore.getState(), agentStatusByPaneKey: foreignReplacement },
      true
    )
    expect(foreignInsertedB).toBe(true)
    expect(Array.from(useAppStore.getState().agentStatusByPaneKey.keys())).toEqual([foreignKeyA])

    // Mutating a pending draft inside a staging getter restages cleanly so finalization never invokes throwing getters
    const mutateKey1 = 'tab-mutate-draft:dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    const mutateKey2 = 'tab-mutate-draft:eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
    useAppStore.getState().agentStatusByPaneKey.hasSessionTab('tab-mutate-draft')
    let appendedSecond = false
    let mutateDraft!: ReturnType<AppState['agentStatusByPaneKey']['replace']>
    const mutateEntry1 = {
      ...entry,
      paneKey: mutateKey1,
      get agentType(): 'claude' {
        if (!appendedSecond) {
          appendedSecond = true
          mutateDraft.replace([
            [
              mutateKey2,
              {
                ...entry,
                paneKey: mutateKey2,
                get providerSession(): undefined {
                  throw new Error('late draft providerSession boom')
                }
              }
            ]
          ])
        }
        return 'claude'
      }
    }
    mutateDraft = useAppStore.getState().agentStatusByPaneKey.replace([[mutateKey1, mutateEntry1]])
    expect(() => {
      useAppStore.setState({ agentStatusByPaneKey: mutateDraft })
    }).toThrow('late draft providerSession boom')
    expect(useAppStore.getState().agentStatusByPaneKey.has(mutateKey1)).toBe(false)
    expect(useAppStore.getState().agentStatusByPaneKey.has(mutateKey2)).toBe(false)

    // Appending to a pending draft inside a providerSession getter during statuses.prepare() forces restaging so both rows commit
    const prepKeyA = 'tab-prep-append:12121212-1212-4121-8121-121212121212'
    const prepKeyB = 'tab-prep-append:34343434-3434-4343-8343-343434343434'
    let prepAppended = false
    let prepDraft!: ReturnType<AppState['agentStatusByPaneKey']['replace']>
    const prepEntryA = {
      ...entry,
      paneKey: prepKeyA,
      get providerSession() {
        if (!prepAppended) {
          prepAppended = true
          prepDraft.replace([[prepKeyB, { ...entry, paneKey: prepKeyB, agentType: 'codex' }]])
        }
        return { id: 'sess-prep-a', key: 'session_id' as const }
      }
    }
    prepDraft = useAppStore.getState().agentStatusByPaneKey.replace([[prepKeyA, prepEntryA]])
    useAppStore.setState({ agentStatusByPaneKey: prepDraft })
    expect(prepAppended).toBe(true)
    expect(useAppStore.getState().agentStatusByPaneKey.has(prepKeyA)).toBe(true)
    expect(useAppStore.getState().agentStatusByPaneKey.has(prepKeyB)).toBe(true)

    // Mutating a foreign pending draft inside a staging getter forces restaging so both foreign rows commit
    const foreignMutA = 'tab-foreign-mut:56565656-5656-4565-8565-565656565656'
    const foreignMutB = 'tab-foreign-mut:78787878-7878-4787-8787-787878787878'
    let foreignAppended = false
    let foreignMutDraft!: ReturnType<AppState['agentStatusByPaneKey']['replace']>
    const foreignMutEntryA = {
      ...entry,
      paneKey: foreignMutA,
      get agentType(): 'claude' {
        if (!foreignAppended) {
          foreignAppended = true
          foreignMutDraft.replace([
            [foreignMutB, { ...entry, paneKey: foreignMutB, agentType: 'codex' }]
          ])
        }
        return 'claude'
      }
    }
    foreignMutDraft = acceptedAgentStatuses().replace([[foreignMutA, foreignMutEntryA]])
    useAppStore.setState({ agentStatusByPaneKey: foreignMutDraft })
    expect(foreignAppended).toBe(true)
    expect(Array.from(useAppStore.getState().agentStatusByPaneKey.keys())).toEqual([
      foreignMutA,
      foreignMutB
    ])

    // Throwing titleRevision Proxy getter fails during staging with zero row or projection mutations
    const proxyKey = 'tab-proxy-rev:90909090-9090-4909-8909-909090909090'
    const rawProxyDraft = useAppStore
      .getState()
      .agentStatusByPaneKey.replace([[proxyKey, { ...entry, paneKey: proxyKey }]])
    const throwingRevProxy = new Proxy(rawProxyDraft, {
      get(target, prop, receiver) {
        if (prop === 'titleRevision') {
          throw new Error('titleRevision boom')
        }
        const value = Reflect.get(target, prop, target)
        return typeof value === 'function' ? value.bind(receiver) : value
      }
    })
    expect(() => {
      useAppStore.setState({ agentStatusByPaneKey: throwingRevProxy })
    }).toThrow('titleRevision boom')
    expect(useAppStore.getState().agentStatusByPaneKey.has(proxyKey)).toBe(false)
    expect(
      useAppStore.getState().agentStatusByPaneKey.projection.terminalLeafAgentTypes('tab-proxy-rev')
    ).toEqual({})

    // Refresh keys with throwing second element fail before commit without queueing notices for the first element
    const refreshKey1 = 'tab-refresh-throw:abababab-abab-4aba-8aba-abababababab'
    let refreshNotifies = 0
    const unsubRefresh = useAppStore.getState().agentStatusByPaneKey.subscribe(refreshKey1, () => {
      refreshNotifies += 1
    })
    try {
      const badRefreshKeys: string[] = [refreshKey1]
      Object.defineProperty(badRefreshKeys, 1, {
        enumerable: true,
        get() {
          throw new Error('refresh element boom')
        }
      })
      badRefreshKeys.length = 2
      expect(() => {
        const badDraft = useAppStore.getState().agentStatusByPaneKey.refresh(badRefreshKeys)
        useAppStore.setState({ agentStatusByPaneKey: badDraft })
      }).toThrow('refresh element boom')
      useAppStore.setState((s) => ({ sortEpoch: s.sortEpoch + 1 }))
      expect(refreshNotifies).toBe(0)
    } finally {
      unsubRefresh()
    }

    // Rebuilding projection preserves nextRowRevision monotonicity, notification delivery after listener reconciliation, same-pane session removal, and accepted tab fallback order
    const orderTabId = 'tab-order-preserve'
    const orderLeafA = '88888888-8888-4888-8888-888888888888'
    const orderLeafB = '99999999-9999-4999-8999-999999999999'
    const orderKeyA = `${orderTabId}:${orderLeafA}`
    const orderKeyB = `${orderTabId}:${orderLeafB}`
    useAppStore.setState((s) => ({
      tabsByWorktree: {
        ...s.tabsByWorktree,
        'wt-r6': [
          {
            id: orderTabId,
            ptyId: 'pty-r6',
            worktreeId: 'wt-r6',
            title: 'Order',
            customTitle: null,
            color: null,
            defaultTitle: 'Terminal 1',
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      paneForegroundAgentByPaneKey: {
        ...s.paneForegroundAgentByPaneKey,
        [orderKeyB]: {
          agent: 'codex',
          shellForeground: false,
          routingRevoked: false,
          updatedAt: 1_700_000_000_000
        }
      }
    }))
    useAppStore.getState().setAgentStatus(orderKeyA, {
      state: 'working',
      prompt: 'initial-prompt',
      agentType: 'claude'
    })
    useAppStore.getState().setAgentStatus(orderKeyB, {
      state: 'working',
      prompt: 'second-prompt',
      agentType: 'codex'
    })
    // Trigger reconciliation from inside a pane listener and verify notifications do not wedge and list() updates on subsequent prompt writes
    let listenerReconciled = false
    let listenerCalls = 0
    let samePaneDelta = 0
    const unsubR6 = useAppStore.getState().agentStatusByPaneKey.subscribe(orderKeyA, () => {
      listenerCalls += 1
      if (!listenerReconciled) {
        listenerReconciled = true
        let innerReads = 0
        const samePaneKey = 'tab-same-pane:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
        const samePaneOuter = {
          ...entry,
          paneKey: samePaneKey,
          get agentType(): 'claude' {
            innerReads += 1
            if (innerReads === 2) {
              const innerDraft = useAppStore.getState().agentStatusByPaneKey.replace([
                [
                  samePaneKey,
                  {
                    ...entry,
                    paneKey: samePaneKey,
                    providerSession: { id: 'sess-removed', key: 'session_id' as const }
                  }
                ]
              ])
              useAppStore.setState({ agentStatusByPaneKey: innerDraft })
            }
            return 'claude'
          }
        }
        const beforeInnerRev = useAppStore.getState().agentStatusByPaneKey.sessionRevision
        const samePaneDraft = useAppStore
          .getState()
          .agentStatusByPaneKey.replace([[samePaneKey, samePaneOuter]])
        useAppStore.setState({ agentStatusByPaneKey: samePaneDraft })
        samePaneDelta = useAppStore.getState().agentStatusByPaneKey.sessionRevision - beforeInnerRev
      }
    })
    try {
      useAppStore.getState().setAgentStatus(orderKeyA, {
        state: 'working',
        prompt: 'trigger-reconcile',
        agentType: 'claude'
      })
      expect(listenerReconciled).toBe(true)
      // Inner added session (+1), outer removed it (+1) -> revision must advance by 2.
      expect(samePaneDelta).toBe(2)
      const callsAfterReconcile = listenerCalls
      // Tab fallback order on layout-less tab must still prefer claude (first accepted key) over codex (foreground-only key).
      expect(
        useAppStore.getState().agentStatusByPaneKey.projection.tabBar().tabAgentTypesByTabId[
          orderTabId
        ]
      ).toBe('claude')
      // Warm list() cache, then update prompt: nextRowRevision must advance past reconciled bucket revision.
      expect(
        useAppStore.getState().agentStatusByPaneKey.projection.list('wt-r6')[0]?.entry.prompt
      ).toBe('trigger-reconcile')
      useAppStore.getState().setAgentStatus(orderKeyA, {
        state: 'working',
        prompt: 'post-reconcile-prompt',
        agentType: 'claude'
      })
      expect(listenerCalls).toBeGreaterThan(callsAfterReconcile)
      expect(
        useAppStore.getState().agentStatusByPaneKey.projection.list('wt-r6')[0]?.entry.prompt
      ).toBe('post-reconcile-prompt')
    } finally {
      unsubR6()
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
