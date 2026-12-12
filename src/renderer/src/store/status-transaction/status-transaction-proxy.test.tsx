// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '../index'
import { acceptedAgentStatuses } from '../slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AppState } from '../types'

describe('withStatusTransaction proxied status handles', () => {
  const initialAppState = useAppStore.getInitialState()

  afterEach(() => {
    useAppStore.setState(initialAppState, true)
  })

  it('preserves staging atomicity, same-owner refresh isolation, frozen forwarding targets, and getter-free freshness across Proxies', () => {
    const entry = {
      paneKey: 'tab-tx:leaf-1',
      state: 'done' as const,
      prompt: 'test',
      agentType: 'claude' as const,
      updatedAt: 1_700_000_000_000,
      stateStartedAt: 1_700_000_000_000,
      stateHistory: []
    }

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

    // Transparent new Proxy(draft, {}) commits cleanly
    const transparentKey = 'tab-transparent-proxy:12121212-1111-4111-8111-121212121212'
    const transparentDraft = new Proxy(
      useAppStore
        .getState()
        .agentStatusByPaneKey.replace([[transparentKey, { ...entry, paneKey: transparentKey }]]),
      {}
    )
    useAppStore.setState({ agentStatusByPaneKey: transparentDraft })
    expect(useAppStore.getState().agentStatusByPaneKey.has(transparentKey)).toBe(true)

    // String+iterator forwarding Proxy catches draft mutations during preparation and isolates external tuples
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
    const externalTuples = Array.from(rawDeepDraft.replacementsSince(0))
    Object.defineProperty(externalTuples[0], 1, {
      enumerable: true,
      get() {
        throw new Error('external tuple getter must never run')
      }
    })
    useAppStore.setState({ agentStatusByPaneKey: wrapStringForwardingProxy(rawDeepDraft) })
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
      let armed = false
      let didNestedWrite = false
      const rawRefreshDraft = committedAfterProxy.refresh([deepProxyKey, absentRefreshKey])
      const committedProxy = wrapStringForwardingProxy(rawRefreshDraft, (key) => {
        if (key !== 'sharesOwner') {
          return undefined
        }
        return (other: AppState['agentStatusByPaneKey']) => {
          if (armed && !didNestedWrite) {
            didNestedWrite = true
            useAppStore.setState({ activeRepoId: 'nested-shares-owner' })
          }
          return rawRefreshDraft.sharesOwner(other)
        }
      })
      useAppStore.setState({ agentStatusByPaneKey: committedProxy })
      expect([
        proxyRefreshCallsA,
        proxyRefreshCallsB,
        proxyRefreshCallsAbsent,
        useAppStore.getState().agentStatusByPaneKey.sessionRevision
      ]).toEqual([1, 0, 1, revBeforeRefresh])

      // Arm after commit so the nested write runs inside the guarded sharesOwner() comparison on the next unproxied refresh
      armed = true
      useAppStore.setState({
        agentStatusByPaneKey: committedProxy.refresh([deepProxyKey])
      })
      expect([
        didNestedWrite,
        proxyRefreshCallsB,
        useAppStore.getState().agentStatusByPaneKey.sessionRevision
      ]).toEqual([true, 0, revBeforeRefresh])

      // Proxy mutating draft and returning a stale draftVersion cannot bypass closure-backed freshness; unrelated local draft iteration inside getters must not abort merge or replace=true commits
      const spoofKey1 = 'tab-spoof:16161616-1616-4161-8161-161616161616'
      const spoofKey2 = 'tab-spoof:17171717-1717-4171-8171-171717171717'
      const localIterEntry = {
        ...entry,
        paneKey: spoofKey1,
        get providerSession() {
          const local = acceptedAgentStatuses().refresh([])
          local.refresh([...local.keys()])
          return undefined
        }
      }
      const rawSpoofDraft = useAppStore
        .getState()
        .agentStatusByPaneKey.replace([[spoofKey1, localIterEntry]])
      let spoofed = false
      const spoofProxy = wrapStringForwardingProxy(rawSpoofDraft, (key) => {
        if (key === 'refreshKeys' && !spoofed) {
          spoofed = true
          rawSpoofDraft.replace([[spoofKey2, { ...entry, paneKey: spoofKey2 }]])
        }
        return key === 'draftVersion' ? 1 : undefined
      })
      useAppStore.setState({ agentStatusByPaneKey: spoofProxy })
      // Freeze the currently committed .bind(t) forwarding-Proxy target, then exercise unrelated writes, replace=true with local draft iteration, and full store reset
      Object.freeze(rawSpoofDraft)
      useAppStore.setState({ activeRepoId: 'after-freeze-proxy-target' })
      expect(useAppStore.getState().activeRepoId).toBe('after-freeze-proxy-target')
      useAppStore.setState(
        {
          ...useAppStore.getState(),
          agentStatusByPaneKey: useAppStore
            .getState()
            .agentStatusByPaneKey.replace([[spoofKey1, { ...localIterEntry, prompt: 'r15' }]])
        },
        true
      )
      expect([
        useAppStore.getState().agentStatusByPaneKey.has(spoofKey1),
        useAppStore.getState().agentStatusByPaneKey.has(spoofKey2)
      ]).toEqual([true, true])
      // Also verify full store reset while a frozen forwarding-Proxy target is the active committed handle
      const rawResetTarget = useAppStore.getState().agentStatusByPaneKey.refresh([spoofKey1])
      useAppStore.setState({ agentStatusByPaneKey: wrapStringForwardingProxy(rawResetTarget) })
      Object.freeze(rawResetTarget)
      useAppStore.setState(initialAppState, true)
      expect(useAppStore.getState().agentStatusByPaneKey.size).toBe(0)

      // Foreign Proxy whose Symbol.iterator lookup touches a getter iterating an unrelated local draft must succeed on both merge and replace=true
      const foreignIterKey = 'tab-foreign-iter:18181818-1818-4181-8181-181818181818'
      const foreignIterEntry = {
        ...entry,
        paneKey: foreignIterKey,
        get providerSession() {
          const local = acceptedAgentStatuses().refresh([])
          local.refresh([...local.keys()])
          return undefined
        }
      }
      const makeForeignIterProxy = () => {
        const rawForeign = acceptedAgentStatuses().replace([[foreignIterKey, foreignIterEntry]])
        return wrapStringForwardingProxy(rawForeign, (key) => {
          if (key === Symbol.iterator) {
            void rawForeign.get(foreignIterKey)?.providerSession
          }
          return undefined
        })
      }
      useAppStore.setState({ agentStatusByPaneKey: makeForeignIterProxy() })
      expect(useAppStore.getState().agentStatusByPaneKey.has(foreignIterKey)).toBe(true)
      useAppStore.setState(
        { ...useAppStore.getState(), agentStatusByPaneKey: makeForeignIterProxy() },
        true
      )
      expect(useAppStore.getState().agentStatusByPaneKey.has(foreignIterKey)).toBe(true)

      // Same-owner Proxy wrapping prepare()'s returned commit (.bind) must still enforce freshness even when preparing twice and caching changes
      const wrapCommitKey1 = 'tab-wrap-commit:19191919-1919-4191-8191-191919191919'
      const wrapCommitKey2 = 'tab-wrap-commit:20202020-2020-4202-8202-202020202020'
      let wrapCommitAppended = false
      let rawWrapCommitDraft!: ReturnType<AppState['agentStatusByPaneKey']['replace']>
      const wrapCommitEntry = {
        ...entry,
        paneKey: wrapCommitKey1,
        get providerSession() {
          if (!wrapCommitAppended) {
            wrapCommitAppended = true
            rawWrapCommitDraft.replace([[wrapCommitKey2, { ...entry, paneKey: wrapCommitKey2 }]])
          }
          return undefined
        }
      }
      rawWrapCommitDraft = useAppStore
        .getState()
        .agentStatusByPaneKey.replace([[wrapCommitKey1, wrapCommitEntry]])
      let cachedChanges: ReturnType<AppState['agentStatusByPaneKey']['changes']> | null = null
      let freshSibling: AppState['agentStatusByPaneKey'] | null = null
      const wrapCommitProxy = wrapStringForwardingProxy(rawWrapCommitDraft, (key) => {
        if (key === 'changes') {
          return () => {
            // Reading a fresh sibling's changes while returning cached target changes must still catch stale bound commits
            freshSibling?.changes()
            return cachedChanges ?? [...rawWrapCommitDraft.changes()]
          }
        }
        if (key !== 'prepare') {
          return undefined
        }
        return (base?: AppState['agentStatusByPaneKey']) => {
          const commit = rawWrapCommitDraft.prepare(base)
          cachedChanges = [...rawWrapCommitDraft.changes()]
          rawWrapCommitDraft.prepare(base)
          freshSibling = base?.refresh([]) ?? null
          freshSibling?.prepare(base)
          return commit.bind(rawWrapCommitDraft)
        }
      })
      useAppStore.setState({ agentStatusByPaneKey: wrapCommitProxy })
      expect([
        wrapCommitAppended,
        useAppStore.getState().agentStatusByPaneKey.has(wrapCommitKey1),
        useAppStore.getState().agentStatusByPaneKey.has(wrapCommitKey2)
      ]).toEqual([true, true, true])

      // Reading a mutated sibling's changes() before returning fresh target's changes must not cause false retry exhaustion
      const freshSiblingKey = 'tab-fresh-sib:30303030-3030-4303-8303-303030303030'
      const rawFreshTarget = useAppStore
        .getState()
        .agentStatusByPaneKey.replace([[freshSiblingKey, { ...entry, paneKey: freshSiblingKey }]])
      let mutatedSibling: AppState['agentStatusByPaneKey'] | null = null
      const freshTargetProxy = wrapStringForwardingProxy(rawFreshTarget, (key) => {
        if (key === 'changes') {
          return () => {
            mutatedSibling?.changes()
            return [...rawFreshTarget.changes()]
          }
        }
        if (key !== 'prepare') {
          return undefined
        }
        return (base?: AppState['agentStatusByPaneKey']) => {
          const commit = rawFreshTarget.prepare(base)
          mutatedSibling = base?.refresh([]) ?? null
          mutatedSibling?.prepare(base)
          mutatedSibling?.refresh([])
          return commit.bind(rawFreshTarget)
        }
      })
      useAppStore.setState({ agentStatusByPaneKey: freshTargetProxy })
      expect(useAppStore.getState().agentStatusByPaneKey.has(freshSiblingKey)).toBe(true)

      // Strict foreign iterator Proxy rejecting unknown property/symbol reads and shadowed next.call must succeed on both merge and replace=true
      const shadowKey1 = 'tab-shadow:26262626-2626-4262-8262-262626262626'
      const shadowKey2 = 'tab-shadow:27272727-2727-4272-8272-272727272727'
      const makeShadowedCallProxy = () => {
        const rawForeign = acceptedAgentStatuses().replace([
          [shadowKey1, { ...entry, paneKey: shadowKey1 }],
          [shadowKey2, { ...entry, paneKey: shadowKey2 }]
        ])
        return wrapStringForwardingProxy(rawForeign, (key) => {
          if (key !== Symbol.iterator) {
            return undefined
          }
          return () => {
            const inner = rawForeign[Symbol.iterator]()
            const nextFn = Object.assign(() => inner.next(), {
              call: () => ({ done: true as const, value: undefined })
            })
            return new Proxy(
              { next: nextFn },
              {
                get(t, prop) {
                  if (prop === 'next') {
                    return t.next
                  }
                  throw new Error(`unexpected iterator property read: ${String(prop)}`)
                }
              }
            )
          }
        })
      }
      useAppStore.setState({ agentStatusByPaneKey: makeShadowedCallProxy() })
      expect(Array.from(useAppStore.getState().agentStatusByPaneKey.keys())).toEqual([
        shadowKey1,
        shadowKey2
      ])
      useAppStore.setState(
        { ...useAppStore.getState(), agentStatusByPaneKey: makeShadowedCallProxy() },
        true
      )
      expect(Array.from(useAppStore.getState().agentStatusByPaneKey.keys())).toEqual([
        shadowKey1,
        shadowKey2
      ])

      // Forwarding Proxy whose sharesOwner shadows .call with () => false must preserve same-owner refresh semantics
      const shadowOwnerKey = 'tab-shadow-owner:31313131-3131-4313-8313-313131313131'
      useAppStore.setState({
        agentStatusByPaneKey: useAppStore.getState().agentStatusByPaneKey.replace([
          [
            shadowOwnerKey,
            {
              ...entry,
              paneKey: shadowOwnerKey,
              providerSession: { id: 'sess-shadow-owner', key: 'session_id' }
            }
          ]
        ])
      })
      const baseForShadowOwner = useAppStore.getState().agentStatusByPaneKey
      const revBeforeShadowOwner = baseForShadowOwner.sessionRevision
      let shadowOwnerNotifies = 0
      const unsubShadowOwner = baseForShadowOwner.subscribe(shadowOwnerKey, () => {
        shadowOwnerNotifies += 1
      })
      try {
        const rawShadowRefresh = baseForShadowOwner.refresh([shadowOwnerKey])
        const shadowedSharesOwner = Object.assign(
          (other: AppState['agentStatusByPaneKey']) => rawShadowRefresh.sharesOwner(other),
          { call: () => false }
        )
        const shadowOwnerProxy = wrapStringForwardingProxy(rawShadowRefresh, (key) =>
          key === 'sharesOwner' ? shadowedSharesOwner : undefined
        )
        // Commit shadowOwnerProxy first so the next unproxied refresh calls unproxied.sharesOwner(shadowOwnerProxy)
        useAppStore.setState({ agentStatusByPaneKey: shadowOwnerProxy })
        shadowOwnerNotifies = 0
        useAppStore.setState({
          agentStatusByPaneKey: useAppStore
            .getState()
            .agentStatusByPaneKey.refresh([shadowOwnerKey])
        })
        expect([
          shadowOwnerNotifies,
          useAppStore.getState().agentStatusByPaneKey.sessionRevision
        ]).toEqual([1, revBeforeShadowOwner])
      } finally {
        unsubShadowOwner()
      }

      // Foreign iterator Proxy with a stateful next getter (1-entry budget per lookup) must capture next once per ES GetIterator semantics
      const filterDropKey = 'tab-filter:21212121-2121-4212-8212-212121212121'
      const filterKeepKey = 'tab-filter:22222222-2222-4222-8222-222222222222'
      const filterOverBudgetKey = 'tab-filter:23232323-2323-4232-8232-232323232323'
      const makeFilteredForeignProxy = () => {
        const rawForeign = acceptedAgentStatuses().replace([
          [filterDropKey, { ...entry, paneKey: filterDropKey }],
          [filterKeepKey, { ...entry, paneKey: filterKeepKey }],
          [filterOverBudgetKey, { ...entry, paneKey: filterOverBudgetKey }]
        ])
        return wrapStringForwardingProxy(rawForeign, (key) => {
          if (key !== Symbol.iterator) {
            return undefined
          }
          return () => {
            const inner = rawForeign[Symbol.iterator]()
            return new Proxy(inner, {
              get(t, prop) {
                if (prop === 'next') {
                  let remaining = 1
                  return () => {
                    while (remaining > 0) {
                      const step = t.next()
                      if (step.done) {
                        return step
                      }
                      if (step.value[0] !== filterDropKey) {
                        remaining -= 1
                        return step
                      }
                    }
                    return { done: true as const, value: undefined }
                  }
                }
                const value = Reflect.get(t, prop, t)
                return typeof value === 'function' ? value.bind(t) : value
              }
            })
          }
        })
      }
      useAppStore.setState({ agentStatusByPaneKey: makeFilteredForeignProxy() })
      expect(Array.from(useAppStore.getState().agentStatusByPaneKey.keys())).toEqual([
        filterKeepKey
      ])
      useAppStore.setState(
        { ...useAppStore.getState(), agentStatusByPaneKey: makeFilteredForeignProxy() },
        true
      )
      expect(Array.from(useAppStore.getState().agentStatusByPaneKey.keys())).toEqual([
        filterKeepKey
      ])

      // Superseded historical entries with throwing providerSession getters must not abort commits or reorder populated session tabs
      const tabPKey = 'tab-p:24242424-2424-4242-8242-242424242424'
      const tabQKey = 'tab-q:25252525-2525-4252-8252-252525252525'
      useAppStore.setState({
        agentStatusByPaneKey: useAppStore.getState().agentStatusByPaneKey.replace([
          [
            tabPKey,
            { ...entry, paneKey: tabPKey, providerSession: { id: 'sess-p', key: 'session_id' } }
          ],
          [
            tabQKey,
            { ...entry, paneKey: tabQKey, providerSession: { id: 'sess-q', key: 'session_id' } }
          ]
        ])
      })
      // Populate the lazy sessionTabIndex before testing superseded replacements
      expect(Array.from(useAppStore.getState().agentStatusByPaneKey.sessionTabIds())).toEqual([
        'tab-p',
        'tab-q'
      ])
      const throwingSupersededP = {
        ...entry,
        paneKey: tabPKey,
        get providerSession(): undefined {
          throw new Error('superseded getter must never run')
        }
      }
      const supersededDraft = useAppStore.getState().agentStatusByPaneKey.replace([
        [tabPKey, throwingSupersededP],
        [
          tabPKey,
          {
            ...entry,
            paneKey: tabPKey,
            prompt: 'surviving',
            providerSession: { id: 'sess-p', key: 'session_id' }
          }
        ]
      ])
      useAppStore.setState({ agentStatusByPaneKey: supersededDraft })
      expect(useAppStore.getState().agentStatusByPaneKey.get(tabPKey)?.prompt).toBe('surviving')
      expect(Array.from(useAppStore.getState().agentStatusByPaneKey.sessionTabIds())).toEqual([
        'tab-p',
        'tab-q'
      ])
      const supersededReplaceDraft = useAppStore.getState().agentStatusByPaneKey.replace([
        [tabPKey, throwingSupersededP],
        [
          tabPKey,
          {
            ...entry,
            paneKey: tabPKey,
            prompt: 'surviving-replace',
            providerSession: { id: 'sess-p', key: 'session_id' }
          }
        ]
      ])
      useAppStore.setState(
        { ...useAppStore.getState(), agentStatusByPaneKey: supersededReplaceDraft },
        true
      )
      expect(useAppStore.getState().agentStatusByPaneKey.get(tabPKey)?.prompt).toBe(
        'surviving-replace'
      )
      expect(Array.from(useAppStore.getState().agentStatusByPaneKey.sessionTabIds())).toEqual([
        'tab-p',
        'tab-q'
      ])

      // Interleaved superseded inserts A1, B1, A2 on a warmed empty session index must preserve first-insertion tab order [aa, bb]
      useAppStore.setState(initialAppState, true)
      expect(Array.from(useAppStore.getState().agentStatusByPaneKey.sessionTabIds())).toEqual([])
      const aaKey = 'tab-aa:28282828-2828-4282-8282-282828282828'
      const bbKey = 'tab-bb:29292929-2929-4292-8292-292929292929'
      const interleavedDraft = useAppStore.getState().agentStatusByPaneKey.replace([
        [
          aaKey,
          {
            ...entry,
            paneKey: aaKey,
            prompt: 'a1',
            providerSession: { id: 'sess-aa', key: 'session_id' }
          }
        ],
        [
          bbKey,
          {
            ...entry,
            paneKey: bbKey,
            prompt: 'b1',
            providerSession: { id: 'sess-bb', key: 'session_id' }
          }
        ],
        [
          aaKey,
          {
            ...entry,
            paneKey: aaKey,
            prompt: 'a2',
            providerSession: { id: 'sess-aa', key: 'session_id' }
          }
        ]
      ])
      useAppStore.setState({ agentStatusByPaneKey: interleavedDraft })
      expect(Array.from(useAppStore.getState().agentStatusByPaneKey.sessionTabIds())).toEqual([
        'tab-aa',
        'tab-bb'
      ])

      // Re-entrant commit wrapper performing a nested store write before invoking commit() must retry staging so projection and hasActiveAgents() include both panes; changes() Proxy rejecting post-commit reads must not break projection publication
      useAppStore.setState(initialAppState, true)
      const reentTabId = 'tab-reent-commit'
      const reentPane1 = `${reentTabId}:32323232-3232-4323-8323-323232323232`
      const reentPane2 = `${reentTabId}:33333333-3333-4333-8333-333333333333`
      useAppStore.setState((s) => ({
        tabsByWorktree: {
          ...s.tabsByWorktree,
          'wt-reent': [
            {
              id: reentTabId,
              ptyId: 'pty-reent',
              worktreeId: 'wt-reent',
              title: 'Reent',
              customTitle: null,
              color: null,
              defaultTitle: 'Terminal 1',
              sortOrder: 0,
              createdAt: 1
            }
          ]
        }
      }))
      let didNestedCommitWrite = false
      const rawReentDraft = useAppStore
        .getState()
        .agentStatusByPaneKey.replace([
          [reentPane1, { ...entry, paneKey: reentPane1, state: 'done', worktreeId: 'wt-reent' }]
        ])
      const reentCommitProxy = wrapStringForwardingProxy(rawReentDraft, (key) => {
        if (key === 'changes') {
          return () => {
            const actual = rawReentDraft.changes()
            return new Proxy(actual, {
              get(t, prop) {
                if (!rawReentDraft.hasPendingChanges()) {
                  throw new Error('post-commit changes read must never occur')
                }
                const value = Reflect.get(t, prop, t)
                return typeof value === 'function' ? value.bind(t) : value
              }
            })
          }
        }
        if (key !== 'prepare') {
          return undefined
        }
        return (base?: AppState['agentStatusByPaneKey']) => {
          const commit = rawReentDraft.prepare(base)
          return () => {
            if (!didNestedCommitWrite) {
              didNestedCommitWrite = true
              useAppStore.setState({
                agentStatusByPaneKey: useAppStore
                  .getState()
                  .agentStatusByPaneKey.replace([
                    [
                      reentPane2,
                      { ...entry, paneKey: reentPane2, state: 'working', worktreeId: 'wt-reent' }
                    ]
                  ])
              })
            }
            commit()
          }
        }
      })
      useAppStore.setState({ agentStatusByPaneKey: reentCommitProxy })
      const finalStatuses = useAppStore.getState().agentStatusByPaneKey
      expect(didNestedCommitWrite).toBe(true)
      expect([finalStatuses.has(reentPane1), finalStatuses.has(reentPane2)]).toEqual([true, true])
      expect(
        finalStatuses.projection
          .list('wt-reent')
          .map((row) => row.paneKey)
          .sort()
      ).toEqual([reentPane1, reentPane2].sort())
      expect(finalStatuses.projection.hasActiveAgents()).toBe(true)

      // Post-commit re-entrant wrapper must preserve monotonic sessionRevision/commitSeq, fresh pairedDeviceIdByEnvironmentId, both panes, and tab ID 'constructor'
      useAppStore.setState(initialAppState, true)
      const postTabId = 'constructor'
      const postPane1 = `${postTabId}:34343434-3434-4343-8343-343434343434`
      const postPane2 = `${postTabId}:35353535-3535-4353-8353-353535353535`
      const makeEnv = (pairedDeviceId: string) => ({
        id: 'env-post',
        name: 'Post',
        createdAt: 1,
        updatedAt: 1,
        pairedDeviceId,
        lastUsedAt: null,
        runtimeId: null,
        endpoints: [],
        preferredEndpointId: 'ep-1'
      })
      useAppStore.setState((s) => ({
        runtimeEnvironments: [makeEnv('first')],
        tabsByWorktree: {
          ...s.tabsByWorktree,
          'wt-post': [
            {
              id: postTabId,
              ptyId: 'pty-post',
              worktreeId: 'wt-post',
              title: 'Post',
              customTitle: null,
              color: null,
              defaultTitle: 'Terminal 1',
              sortOrder: 0,
              createdAt: 1
            }
          ]
        }
      }))
      const observedRevs: number[] = []
      const observedSeqs: number[] = []
      const unsubPostRev = useAppStore.subscribe((s) => {
        observedRevs.push(s.agentStatusByPaneKey.sessionRevision)
        observedSeqs.push(s.agentStatusByPaneKey.commitSeq)
      })
      try {
        let didPostNestedWrite = false
        const rawPostDraft = useAppStore.getState().agentStatusByPaneKey.replace([
          [
            postPane1,
            {
              ...entry,
              paneKey: postPane1,
              state: 'done',
              worktreeId: 'wt-post',
              providerSession: { id: 'sess-post-1', key: 'session_id' }
            }
          ]
        ])
        const postCommitProxy = wrapStringForwardingProxy(rawPostDraft, (key) => {
          if (key !== 'prepare') {
            return undefined
          }
          return (base?: AppState['agentStatusByPaneKey']) => {
            const commit = rawPostDraft.prepare(base)
            return () => {
              commit()
              if (!didPostNestedWrite) {
                didPostNestedWrite = true
                useAppStore.setState({
                  runtimeEnvironments: [makeEnv('second')],
                  agentStatusByPaneKey: useAppStore.getState().agentStatusByPaneKey.replace([
                    [
                      postPane2,
                      {
                        ...entry,
                        paneKey: postPane2,
                        state: 'working',
                        worktreeId: 'wt-post',
                        providerSession: { id: 'sess-post-2', key: 'session_id' }
                      }
                    ]
                  ])
                })
              }
            }
          }
        })
        useAppStore.setState({ agentStatusByPaneKey: postCommitProxy })
        const postStatuses = useAppStore.getState().agentStatusByPaneKey
        expect([
          didPostNestedWrite,
          postStatuses.has(postPane1),
          postStatuses.has(postPane2),
          postStatuses.projection.hasActiveAgents(),
          observedRevs.every((rev, i) => i === 0 || rev >= observedRevs[i - 1]),
          observedSeqs.every((seq, i) => i === 0 || seq >= observedSeqs[i - 1]),
          useAppStore.getState().pairedDeviceIdByEnvironmentId.resolve().get('env-post')
        ]).toEqual([true, true, true, true, true, true, 'second'])
      } finally {
        unsubPostRev()
      }

      // Unrelated local draft commit inside a pre-commit wrapper must never consume the outer guard or double-count active agents
      useAppStore.setState(initialAppState, true)
      const localGuardKey = 'tab-local-guard:36363636-3636-4363-8363-363636363636'
      const localNestedKey = 'tab-local-guard:37373737-3737-4373-8373-373737373737'
      let didLocalPreWrite = false
      const rawLocalGuardDraft = useAppStore
        .getState()
        .agentStatusByPaneKey.replace([
          [localGuardKey, { ...entry, paneKey: localGuardKey, state: 'working' }]
        ])
      const localGuardProxy = wrapStringForwardingProxy(rawLocalGuardDraft, (key) => {
        if (key !== 'prepare') {
          return undefined
        }
        return (base?: AppState['agentStatusByPaneKey']) => {
          const commit = rawLocalGuardDraft.prepare(base)
          return () => {
            if (!didLocalPreWrite) {
              didLocalPreWrite = true
              acceptedAgentStatuses()
                .replace([['tab-other:38383838-3838-4383-8383-383838383838', entry]])
                .prepare()()
              useAppStore.setState({
                agentStatusByPaneKey: useAppStore
                  .getState()
                  .agentStatusByPaneKey.replace([
                    [localNestedKey, { ...entry, paneKey: localNestedKey, state: 'done' }]
                  ])
              })
            }
            commit()
          }
        }
      })
      useAppStore.setState({ agentStatusByPaneKey: localGuardProxy })
      useAppStore.setState({
        agentStatusByPaneKey: useAppStore.getState().agentStatusByPaneKey.replace([
          [localGuardKey, null],
          [localNestedKey, null]
        ])
      })
      expect([
        useAppStore.getState().agentStatusByPaneKey.size,
        useAppStore.getState().agentStatusByPaneKey.projection.hasActiveAgents()
      ]).toEqual([0, false])

      // Retrying commit() after a throwing projection must still fail without leaking committed rows
      const throwProjKey = 'tab-throw-proj:39393939-3939-4393-8393-393939393939'
      const rawThrowProjDraft = useAppStore
        .getState()
        .agentStatusByPaneKey.replace([[throwProjKey, { ...entry, paneKey: throwProjKey }]])
      const throwProjProxy = wrapStringForwardingProxy(rawThrowProjDraft, (key) => {
        if (key === 'projection') {
          return new Proxy(rawThrowProjDraft.projection, {
            get(t, prop) {
              if (prop === 'prepare') {
                return () => () => {
                  throw new Error('projection commit failed')
                }
              }
              const value = Reflect.get(t, prop, t)
              return typeof value === 'function' ? value.bind(t) : value
            }
          })
        }
        if (key === 'prepare') {
          return (base?: AppState['agentStatusByPaneKey']) => {
            const commit = rawThrowProjDraft.prepare(base)
            return () => {
              try {
                commit()
              } catch {
                commit()
              }
            }
          }
        }
        return undefined
      })
      expect(() => {
        useAppStore.setState({ agentStatusByPaneKey: throwProjProxy })
      }).toThrow('projection commit failed')
      expect(useAppStore.getState().agentStatusByPaneKey.has(throwProjKey)).toBe(false)
    } finally {
      unsubProxyA()
      unsubProxyB()
      unsubProxyAbsent()
    }
  })
})
