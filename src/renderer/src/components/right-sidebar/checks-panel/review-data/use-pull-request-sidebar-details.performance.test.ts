// @vitest-environment happy-dom

// #71667: shared PR readers must not lose a push or multiply provider reads.
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { workItemDetailsCache } from '@/lib/work-items/github/work-item-details-cache'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import { RUNTIME_PROTOCOL_VERSION } from '#shared/remote-runtime/protocol/protocol-version'
import type { Repo } from '#shared/repository/repo-types'
import { makeDetails, makePR, REPO } from '../pull-request-sidebar-details.test-harness'
import {
  getSidebarWorkItemDetailsCacheKey,
  refreshPullRequestSidebarDetails,
  usePullRequestSidebarDetails
} from './use-pull-request-sidebar-details'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

type HookSnap = { current: ReturnType<typeof usePullRequestSidebarDetails> | null }
function HookProbe(p: { repo: Repo; pr: PRInfo; prFetchedAt?: number; snap: HookSnap }): null {
  p.snap.current = usePullRequestSidebarDetails(p.repo, p.pr, true, p.prFetchedAt)
  return null
}

describe('usePullRequestSidebarDetails target validation, save isolation, and race fencing', () => {
  const movedPR = makePR(42, { headSha: 'sha-42-v2', updatedAt: '2026-12-16T10:05:00Z' })
  let root: Root
  const tick = (ms = 10) => act(async () => vi.advanceTimersByTimeAsync(ms))
  const mountPR = async (pr: PRInfo, snap: HookSnap, repo = REPO) => {
    act(() => root.render(createElement(HookProbe, { repo, pr, prFetchedAt: Date.now(), snap })))
    await tick()
  }
  const settle = (fn: () => void) => act(async () => (fn(), await vi.advanceTimersByTimeAsync(10)))
  const pumpUpdates = async (pr: PRInfo, snap: HookSnap, count = 3, stepMs = 5_000) => {
    for (let i = 0; i < count; i += 1) {
      await tick(stepMs)
      await mountPR(pr, snap)
    }
  }
  const createDetailsDriver = (resolveOk: (number: number) => GitHubWorkItemDetails) => {
    const state: {
      mode: 'ok' | 'reject' | 'null'
      held: PromiseWithResolvers<GitHubWorkItemDetails | null> | null
      calls: number
      wakeFlags: (boolean | undefined)[]
    } = { mode: 'ok', held: null, calls: 0, wakeFlags: [] }
    const workItemDetails = async (args: { number: number; wakeWslDistro?: boolean }) => {
      state.calls += 1
      state.wakeFlags.push(args.wakeWslDistro)
      if (state.held) {
        const p = state.held
        state.held = null
        return p.promise
      }
      if (state.mode === 'reject') {
        throw new Error('transient details failure')
      }
      return state.mode === 'null' ? null : resolveOk(args.number)
    }
    vi.stubGlobal('api', { ...window.api, gh: { ...window.api?.gh, workItemDetails } })
    return state
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-16T12:00:00Z'))
    workItemDetailsCache.clear()
    root = createRoot(document.createElement('div'))
  })

  afterEach(() => {
    act(() => root.unmount())
    workItemDetailsCache.clear()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('rejects mismatched fork/app#42 details returned for upstream/app#42 on a legacy paired server', async () => {
    const executionHostId = 'runtime:env-legacy-details-target'
    const pairedRepo: Repo = { ...REPO, id: 'repo-paired-legacy', executionHostId }
    const prFor = (owner: string) =>
      makePR(42, {
        url: `https://github.com/${owner}/app/pull/42`,
        prRepo: { host: 'github.com', owner, repo: 'app' }
      })
    const upstreamPR = prFor('upstream')
    const forkDetails = makeDetails(prFor('fork'), 'wrong fork body')
    const receivedParams: unknown[] = []
    vi.stubGlobal('api', {
      ...window.api,
      runtimeEnvironments: {
        ...window.api?.runtimeEnvironments,
        call: vi.fn(async ({ method, params }: { method: string; params?: unknown }) =>
          method === 'status.get'
            ? {
                id: '1',
                ok: true,
                result: {
                  protocolVersion: RUNTIME_PROTOCOL_VERSION,
                  runtimeId: 'rt-legacy-1',
                  capabilities: []
                }
              }
            : method === 'github.workItemDetails'
              ? (receivedParams.push(params), { id: '2', ok: true, result: forkDetails })
              : { id: '3', ok: true, result: null }
        )
      }
    })
    const cacheKey = getSidebarWorkItemDetailsCacheKey(pairedRepo, upstreamPR)
    await refreshPullRequestSidebarDetails(pairedRepo, upstreamPR)
    expect(receivedParams).toHaveLength(1)
    expect(receivedParams[0]).not.toHaveProperty('ownerRepo')
    expect(workItemDetailsCache.get(cacheKey)).toMatchObject({
      details: null,
      error: expect.stringContaining('upstream/app#42')
    })

    workItemDetailsCache.clear()
    const snap: HookSnap = { current: null }
    await mountPR(upstreamPR, snap, pairedRepo)
    expect(snap.current?.details).toBeNull()
    expect(workItemDetailsCache.get(cacheKey)?.details).toBeNull()
    expect(snap.current?.error).toContain('upstream/app#42')
  })

  it.each(['settled', 'started', 'queued'])(
    'isolates a %s read across account changes',
    async (phase) => {
      const pr = makePR(42)
      const snap: HookSnap = { current: null }
      let user = 'alice'
      const account = () => ({ ...REPO, ghAccount: { host: 'github.com', user } })
      let calls = 0
      const gate = Promise.withResolvers<void>()
      const workItemDetails = async (args: { expectedGhAccount?: Repo['ghAccount'] | null }) => {
        const first = ++calls === 1
        if (first && phase === 'queued') {
          await gate.promise
        }
        if (args.expectedGhAccount && args.expectedGhAccount.user !== user) {
          throw new Error('Account changed')
        }
        const result = makeDetails(pr, `read as ${user}`)
        if (first && phase === 'started') {
          await gate.promise
        }
        return result
      }
      vi.stubGlobal('api', { ...window.api, gh: { ...window.api?.gh, workItemDetails } })
      const switchTo = async (login: string) => {
        user = login
        await mountPR(pr, snap, account())
        return [calls, snap.current?.details?.body]
      }
      const initial = phase === 'settled' ? 'read as alice' : undefined
      expect(await switchTo('alice')).toEqual([1, initial])
      expect(await switchTo('bob')).toEqual([2, 'read as bob'])
      await settle(() => gate.resolve())
      expect(snap.current?.details?.body).toBe('read as bob')
      const total = phase === 'queued' ? 3 : 2
      expect(await switchTo('alice')).toEqual([total, 'read as alice'])
    }
  )

  it('binds setBody to its originating PR so a late save after switching A -> B patches A and leaves B untouched', async () => {
    const d = createDetailsDriver((n) => makeDetails(makePR(n), `PR #${n} initial body`))
    const [prA, prB] = [makePR(42), makePR(99)]
    const [keyA, keyB] = [
      getSidebarWorkItemDetailsCacheKey(REPO, prA),
      getSidebarWorkItemDetailsCacheKey(REPO, prB)
    ]
    const snap: HookSnap = { current: null }
    await mountPR(prA, snap)
    expect(snap.current?.details?.body).toBe('PR #42 initial body')
    const setBodyA = snap.current!.setBody

    await mountPR(prB, snap)
    expect(snap.current?.details?.body).toBe('PR #99 initial body')

    const activeBReload = (d.held = Promise.withResolvers<GitHubWorkItemDetails | null>())
    await act(async () => (snap.current?.reloadDetails(), await Promise.resolve()))
    const bPendingBefore = workItemDetailsCache.get(keyB)?.pending
    expect(bPendingBefore).toBeDefined()

    act(() => setBodyA('PR #42 saved late'))
    expect([
      snap.current?.details?.body,
      workItemDetailsCache.get(keyB)?.pending,
      workItemDetailsCache.get(keyA)?.details?.body
    ]).toEqual(['PR #99 initial body', bPendingBefore, 'PR #42 saved late'])

    await settle(() => activeBReload.resolve(makeDetails(prB, 'PR #99 refreshed body')))
    expect(snap.current?.details?.body).toBe('PR #99 refreshed body')
    await mountPR(prA, snap)
    expect([d.calls, snap.current?.details?.body]).toEqual([3, 'PR #42 saved late'])
  })

  const sharedRead = (current: PRInfo) => {
    const d = createDetailsDriver(() => makeDetails(current, 'new'))
    const first = (d.held = Promise.withResolvers<GitHubWorkItemDetails | null>())
    const snap: HookSnap = { current: null }
    const show = (at: number, ...cards: PRInfo[]) => {
      const readers = cards.map((pr, i) => {
        const target = i === cards.length - 1 ? snap : { current: null }
        const prFetchedAt = i === 0 ? at : undefined
        return createElement(HookProbe, { repo: REPO, pr, snap: target, prFetchedAt })
      })
      act(() => root.render(createElement(Fragment, null, ...readers)))
    }
    return { d, first, snap, show }
  }

  it('shares one read when nine older cards join the current reader', async () => {
    const { d, first, snap, show } = sharedRead(movedPR)
    const older = Array.from({ length: 9 }, () => makePR(42))
    show(1, movedPR)
    await tick()
    show(1, movedPR, ...older)
    show(2, movedPR, ...older)
    await settle(() => first.resolve(makeDetails(movedPR)))
    expect([d.calls, snap.current?.details?.headSha]).toEqual([1, 'sha-42-v2'])
  })

  it.each(['ok', 'reject'] as const)(
    'keeps one push follow-up when a second reader reports the original head again (%s)',
    async (mode) => {
      const a = makePR(42)
      const b = makePR(42, { headSha: 'sha-42-v2' })
      const { d, first, snap, show } = sharedRead(b)
      show(1, a, a)
      await tick()
      show(1, a, b)
      show(2, a, b)
      d.mode = mode
      if (mode === 'reject') {
        await settle(() => first.reject(new Error('stale read failed')))
        show(Date.now(), a, b)
        await tick()
        expect([d.calls, snap.current?.hasFailedRead]).toEqual([2, true])
      } else {
        await settle(() => first.resolve(makeDetails(a, 'old')))
        expect([d.calls, snap.current?.details?.body]).toEqual([2, 'new'])
      }
    }
  )

  it('fences failed warm revalidations across mounted prFetchedAt updates, preserves errors on null, and retires stale reads on setBody', async () => {
    let bodyVersion = 'warm A'
    const d = createDetailsDriver((n) => makeDetails(makePR(n), bodyVersion))
    const prA = makePR(42)
    const keyA = getSidebarWorkItemDetailsCacheKey(REPO, prA)
    const snap: HookSnap = { current: null }

    await mountPR(prA, snap)
    expect([d.calls, d.wakeFlags, snap.current?.details?.body]).toEqual([1, [undefined], 'warm A'])

    await tick(301_000)
    d.mode = 'reject'
    await mountPR(prA, snap)
    expect([d.calls, snap.current?.details?.body]).toEqual([2, 'warm A'])
    expect(workItemDetailsCache.get(keyA)?.error).toContain('transient details failure')
    await pumpUpdates(prA, snap)
    expect(d.calls).toBe(2)

    d.mode = 'null'
    await settle(() => snap.current?.reloadDetails())
    expect([d.calls, d.wakeFlags.at(-1), snap.current?.details?.body]).toEqual([3, true, 'warm A'])
    expect(workItemDetailsCache.get(keyA)?.error).toContain('transient details failure')
    await pumpUpdates(prA, snap)
    expect(d.calls).toBe(3)

    d.mode = 'ok'
    bodyVersion = 'recovered warm A'
    act(() => root.render(null))
    await tick(50)
    await mountPR(prA, snap)
    expect([d.calls, snap.current?.details?.body]).toEqual([4, 'recovered warm A'])
    expect(workItemDetailsCache.get(keyA)?.error).toBeUndefined()

    d.mode = 'reject'
    await pumpUpdates(movedPR, snap, 4, 1_000)
    expect([d.calls, snap.current?.hasFailedRead]).toEqual([5, true])

    d.mode = 'ok'
    bodyVersion = 'fresh body after save'
    const staleInFlight = (d.held = Promise.withResolvers<GitHubWorkItemDetails | null>())
    await act(async () => (snap.current?.reloadDetails(), await Promise.resolve()))
    const beforeSave = d.calls
    act(() => snap.current?.setBody('edited body saved locally'))
    expect(snap.current?.details?.body).toBe('edited body saved locally')
    await settle(() => staleInFlight.resolve(makeDetails(movedPR, 'stale body before save')))
    expect(snap.current?.hasFailedRead).toBe(false)
    expect(d.calls).toBe(beforeSave + 1)
    expect(snap.current?.details?.body).toBe('fresh body after save')
  })

  it.each([
    ['cold', 'ok'],
    ['cold', 'reject'],
    ['cold', 'null'],
    ['warm', 'reject'],
    ['warm', 'null']
  ] as const)('follows an advanced PR head after a %s read settles as %s', async (cache, mode) => {
    const prA = makePR(42)
    const prB = movedPR
    let response = makeDetails(prA, 'warm body A')
    const d = createDetailsDriver(() => response)
    const snap: HookSnap = { current: null }
    if (cache === 'warm') {
      await mountPR(prA, snap)
      expect([d.calls, snap.current?.details?.body]).toEqual([1, 'warm body A'])
      await tick(301_000)
    }

    response = makeDetails(prB, 'body for SHA B')
    const inFlightA = (d.held = Promise.withResolvers<GitHubWorkItemDetails | null>())
    const expectedWhilePending = cache === 'warm' ? 2 : 1
    await mountPR(prA, snap)
    expect(d.calls).toBe(expectedWhilePending)
    await tick(1_000)
    await mountPR(prB, snap)
    expect(d.calls).toBe(expectedWhilePending)
    d.mode = mode
    await settle(() =>
      mode === 'reject'
        ? inFlightA.reject(new Error('failed A'))
        : inFlightA.resolve(mode === 'null' ? null : makeDetails(prA, 'stale body for SHA A'))
    )
    expect(d.calls).toBe(expectedWhilePending + 1)
    if (mode === 'ok') {
      expect(snap.current?.details).toEqual(response)
    } else {
      await pumpUpdates(prB, snap)
      expect(d.calls).toBe(expectedWhilePending + 1)
    }
  })

  it('defers details-cache mutation listeners until first consumer or write and invalidates retained entries after unmount', async () => {
    const MUTATED_EVT = 'orca:github-work-item-details-cache-mutated'
    type Mut = { repoPath: string; repoId?: string; type: 'issue' | 'pr'; number: number }
    const ipcHandlers: ((p: Mut) => void)[] = []
    const onWorkItemMutated = vi.fn((cb: (p: Mut) => void) => (ipcHandlers.push(cb), () => {}))
    vi.stubGlobal('api', { ...window.api, gh: { ...window.api?.gh, onWorkItemMutated } })
    const addSpy = vi.spyOn(window, 'addEventListener')
    const winCalls = () => addSpy.mock.calls.filter(([evt]) => evt === MUTATED_EVT)
    try {
      vi.resetModules()
      const [cacheMod, eventsMod, refreshMod, hookMod] = await Promise.all([
        import('@/lib/work-items/github/work-item-details-cache'),
        import('@/lib/work-items/github/github-work-item-details-cache-events'),
        import('../refresh/hosted-review-manual-refresh'),
        import('./use-pull-request-sidebar-details')
      ])
      await import('../ChecksPanel')
      await import('@/components/github-item-dialog/load-item-details/use-github-work-item-details')
      const pr = makePR(42)
      const key = hookMod.getSidebarWorkItemDetailsCacheKey(REPO, pr)
      expect(hookMod.hasActivePullRequestSidebarDetailsSubscriber(key)).toBe(false)
      await expect(refreshMod.refreshGitHubSidebarCaches(REPO, pr)).resolves.toBeUndefined()
      expect([onWorkItemMutated.mock.calls.length, winCalls().length]).toEqual([0, 0])

      const keysSpy = vi.spyOn(cacheMod.workItemDetailsCache, 'keys')
      const mutation = { repoPath: REPO.path, repoId: REPO.id, type: 'pr' as const, number: 42 }
      for (const n of [10, 100]) {
        keysSpy.mockClear()
        for (let i = 0; i < n; i += 1) {
          eventsMod.emitGitHubWorkItemDetailsCacheMutation(mutation)
        }
        expect([
          keysSpy.mock.calls.length,
          onWorkItemMutated.mock.calls.length,
          winCalls().length
        ]).toEqual([0, 0, 0])
      }

      const unsub = cacheMod.subscribeWorkItemDetailsCache(() => {})
      cacheMod.touchWorkItemDetailsCache(key, { details: makeDetails(pr), fetchedAt: Date.now() })
      cacheMod.subscribeWorkItemDetailsCache(() => {})()
      unsub()
      expect([onWorkItemMutated.mock.calls.length, winCalls().length]).toEqual([1, 1])

      ipcHandlers.forEach((h) => h(mutation))
      expect(cacheMod.workItemDetailsCache.get(key)?.rereadOwed).toBe(true)
      cacheMod.touchWorkItemDetailsCache(key, { details: makeDetails(pr), fetchedAt: Date.now() })
      eventsMod.emitGitHubWorkItemDetailsCacheMutation(mutation)
      expect(cacheMod.workItemDetailsCache.get(key)?.rereadOwed).toBe(true)

      cacheMod.workItemDetailsCache.clear()
      keysSpy.mockClear()
      for (let i = 0; i < 10; i += 1) {
        ipcHandlers.forEach((h) => h(mutation))
        eventsMod.emitGitHubWorkItemDetailsCacheMutation(mutation)
      }
      expect(keysSpy.mock.calls.length).toBe(0)
    } finally {
      for (const [, fn] of winCalls()) {
        if (fn) {
          window.removeEventListener(MUTATED_EVT, fn)
        }
      }
      addSpy.mockRestore()
    }
  })
})
