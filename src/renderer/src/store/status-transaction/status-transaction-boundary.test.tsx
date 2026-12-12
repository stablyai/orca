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

    // Throwing titleRevision Proxy getter fails cleanly during staging with zero row or projection mutations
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

    // Transparent and string+iterator forwarding Proxies preserve same-owner refresh semantics, catch draft mutations during preparation, and isolate external operation tuples
    const wrapStringForwardingProxy = <T extends object>(
      target: T,
      onGet?: (key: string | symbol) => unknown
    ): T =>
      new Proxy(target, {
        get(t, key) {
          const override = onGet?.(key)
          if (override !== undefined) {
            return override
          }
          const value = Reflect.get(t, key, t)
          return typeof value === 'function' && (typeof key === 'string' || key === Symbol.iterator)
            ? value.bind(t)
            : value
        }
      })
    const transparentKey = 'tab-transparent-proxy:12121212-1111-4111-8111-121212121212'
    const transparentDraft = new Proxy(
      useAppStore
        .getState()
        .agentStatusByPaneKey.replace([[transparentKey, { ...entry, paneKey: transparentKey }]]),
      {}
    )
    useAppStore.setState({ agentStatusByPaneKey: transparentDraft })
    expect(useAppStore.getState().agentStatusByPaneKey.has(transparentKey)).toBe(true)

    const deepProxyKey = 'tab-deep-proxy:13131313-1313-4131-8131-131313131313'
    const deepProxyKey2 = 'tab-deep-proxy:14141414-1414-4141-8141-141414141414'
    const absentRefreshKey = 'tab-deep-proxy:15151515-1515-4151-8151-151515151515'
    let proxyAppended = false
    let rawDeepDraft!: ReturnType<AppState['agentStatusByPaneKey']['replace']>
    const deepEntry = {
      ...entry,
      paneKey: deepProxyKey,
      get providerSession() {
        if (!proxyAppended) {
          proxyAppended = true
          rawDeepDraft.replace([
            [
              deepProxyKey2,
              {
                ...entry,
                paneKey: deepProxyKey2,
                providerSession: { id: 'sess-deep-2', key: 'session_id' as const }
              }
            ]
          ])
        }
        return { id: 'sess-deep-1', key: 'session_id' as const }
      }
    }
    rawDeepDraft = useAppStore.getState().agentStatusByPaneKey.replace([[deepProxyKey, deepEntry]])
    // Mutating a tuple returned by replacementsSince() must never affect internal finalization
    const externalTuples = Array.from(rawDeepDraft.replacementsSince(0))
    Object.defineProperty(externalTuples[0], 1, {
      enumerable: true,
      get() {
        throw new Error('external tuple getter must never run')
      }
    })
    const deepProxy = wrapStringForwardingProxy(rawDeepDraft)
    useAppStore.setState({ agentStatusByPaneKey: deepProxy })
    const committedAfterProxy = useAppStore.getState().agentStatusByPaneKey
    expect(proxyAppended).toBe(true)
    expect(committedAfterProxy.has(deepProxyKey)).toBe(true)
    expect(committedAfterProxy.has(deepProxyKey2)).toBe(true)
    expect(committedAfterProxy.sharesOwner(committedAfterProxy)).toBe(true)
    let proxyRefreshCallsA = 0
    let proxyRefreshCallsB = 0
    let proxyRefreshCallsAbsent = 0
    const unsubProxyA = committedAfterProxy.subscribe(deepProxyKey, () => {
      proxyRefreshCallsA += 1
    })
    const unsubProxyB = committedAfterProxy.subscribe(deepProxyKey2, () => {
      proxyRefreshCallsB += 1
    })
    const unsubProxyAbsent = committedAfterProxy.subscribe(absentRefreshKey, () => {
      proxyRefreshCallsAbsent += 1
    })
    try {
      const revBeforeRefresh = committedAfterProxy.sessionRevision
      useAppStore.setState({
        agentStatusByPaneKey: wrapStringForwardingProxy(
          committedAfterProxy.refresh([deepProxyKey, absentRefreshKey])
        )
      })
      expect(proxyRefreshCallsA).toBe(1)
      expect(proxyRefreshCallsB).toBe(0)
      expect(proxyRefreshCallsAbsent).toBe(1)
      expect(useAppStore.getState().agentStatusByPaneKey.sessionRevision).toBe(revBeforeRefresh)
      useAppStore.setState((s) => ({ sortEpoch: s.sortEpoch + 1 }))
      expect(proxyRefreshCallsA).toBe(1)
      expect(proxyRefreshCallsB).toBe(0)

      // Freezing a committed forwarding-Proxy target must not break subsequent writes or store resets
      Object.freeze(rawDeepDraft)
      useAppStore.setState({ activeRepoId: 'after-freeze-proxy-target' })
      expect(useAppStore.getState().activeRepoId).toBe('after-freeze-proxy-target')

      // Re-entrant store write while forwarding sharesOwner() must not misclassify nested handles as foreign
      const revBeforeReentrant = useAppStore.getState().agentStatusByPaneKey.sessionRevision
      let didNestedWrite = false
      const reentrantProxy = wrapStringForwardingProxy(
        useAppStore.getState().agentStatusByPaneKey.refresh([deepProxyKey]),
        (key) => {
          if (key === 'sharesOwner' && !didNestedWrite) {
            didNestedWrite = true
            useAppStore.setState({ activeRepoId: 'nested-shares-owner' })
          }
          return undefined
        }
      )
      useAppStore.setState({ agentStatusByPaneKey: reentrantProxy })
      expect([
        didNestedWrite,
        proxyRefreshCallsB,
        useAppStore.getState().agentStatusByPaneKey.sessionRevision
      ]).toEqual([true, 0, revBeforeReentrant])

      // Proxy mutating draft and returning a stale draftVersion cannot bypass closure-backed freshness
      const spoofKey1 = 'tab-spoof:16161616-1616-4161-8161-161616161616'
      const spoofKey2 = 'tab-spoof:17171717-1717-4171-8171-171717171717'
      const rawSpoofDraft = useAppStore
        .getState()
        .agentStatusByPaneKey.replace([[spoofKey1, { ...entry, paneKey: spoofKey1 }]])
      let spoofed = false
      const spoofProxy = wrapStringForwardingProxy(rawSpoofDraft, (key) => {
        if (key === 'refreshKeys' && !spoofed) {
          spoofed = true
          rawSpoofDraft.replace([[spoofKey2, { ...entry, paneKey: spoofKey2 }]])
        }
        return key === 'draftVersion' ? 1 : undefined
      })
      useAppStore.setState({ agentStatusByPaneKey: spoofProxy })
      expect(
        [spoofKey1, spoofKey2].map((k) => useAppStore.getState().agentStatusByPaneKey.has(k))
      ).toEqual([true, true])
    } finally {
      unsubProxyA()
      unsubProxyB()
      unsubProxyAbsent()
    }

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

    // Frozen pending draft finalizes cleanly through internal state without throwing or leaking partial rows
    const frozenKey = 'tab-frozen-draft:cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd'
    const frozenDraft = useAppStore
      .getState()
      .agentStatusByPaneKey.replace([[frozenKey, { ...entry, paneKey: frozenKey }]])
    Object.freeze(frozenDraft)
    useAppStore.setState({ agentStatusByPaneKey: frozenDraft })
    expect(useAppStore.getState().agentStatusByPaneKey.has(frozenKey)).toBe(true)
    expect(useAppStore.getState().agentStatusByPaneKey.hasPendingChanges()).toBe(false)

    // Refresh keys whose getter commits the pending draft still forks a fresh draft and delivers refresh immediately
    const refreshCommitKey = 'tab-refresh-commit:efefefef-efef-4efe-8efe-efefefefefef'
    const pendingForRefresh = useAppStore
      .getState()
      .agentStatusByPaneKey.replace([[refreshCommitKey, { ...entry, paneKey: refreshCommitKey }]])
    let refreshCommitNotifies = 0
    const unsubRefreshCommit = useAppStore
      .getState()
      .agentStatusByPaneKey.subscribe(refreshCommitKey, () => {
        refreshCommitNotifies += 1
      })
    try {
      let committedDuringRefresh = false
      const committingRefreshKeys: string[] = []
      Object.defineProperty(committingRefreshKeys, 0, {
        enumerable: true,
        get() {
          if (!committedDuringRefresh) {
            committedDuringRefresh = true
            useAppStore.setState({ agentStatusByPaneKey: pendingForRefresh })
          }
          return refreshCommitKey
        }
      })
      committingRefreshKeys.length = 1
      const refreshedDraft = pendingForRefresh.refresh(committingRefreshKeys)
      expect(committedDuringRefresh).toBe(true)
      const beforeRefreshNotifies = refreshCommitNotifies
      useAppStore.setState({ agentStatusByPaneKey: refreshedDraft })
      expect(refreshCommitNotifies).toBe(beforeRefreshNotifies + 1)
    } finally {
      unsubRefreshCommit()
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
