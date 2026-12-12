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

      // Same-owner Proxy wrapping prepare()'s returned commit in new Proxy(commit, {}) must still enforce freshness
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
      const wrapCommitProxy = wrapStringForwardingProxy(rawWrapCommitDraft, (key) => {
        if (key !== 'prepare') {
          return undefined
        }
        return (base?: AppState['agentStatusByPaneKey']) => {
          const commit = rawWrapCommitDraft.prepare(base)
          // Preparing and mutating an unrelated sibling draft must not steal freshness from commit
          const sibling = base?.refresh([])
          sibling?.prepare(base)
          sibling?.refresh([])
          return commit.bind(rawWrapCommitDraft)
        }
      })
      useAppStore.setState({ agentStatusByPaneKey: wrapCommitProxy })
      expect([
        wrapCommitAppended,
        useAppStore.getState().agentStatusByPaneKey.has(wrapCommitKey1),
        useAppStore.getState().agentStatusByPaneKey.has(wrapCommitKey2)
      ]).toEqual([true, true, true])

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
    } finally {
      unsubProxyA()
      unsubProxyB()
      unsubProxyAbsent()
    }
  })
})
