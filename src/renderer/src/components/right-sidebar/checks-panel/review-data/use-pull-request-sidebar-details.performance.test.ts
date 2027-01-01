// @vitest-environment happy-dom

// #71667: shared PR readers must not lose a push or multiply provider reads.
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { workItemDetailsCache } from '@/lib/work-items/github/work-item-details-cache'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import { RUNTIME_PROTOCOL_VERSION } from '#shared/remote-runtime/protocol/protocol-version'
import type { Repo } from '#shared/repository/repo-types'
import { wrapIo } from '#shared/testing/operation-count.test-support'
import {
  checkReads,
  detailsDriver,
  makeDetails,
  makePR,
  REPO
} from '../pull-request-sidebar-details.test-harness'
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
  const pr = makePR(42)
  const keyA = getSidebarWorkItemDetailsCacheKey(REPO, pr)
  const movedPR = makePR(42, { headSha: 'sha-42-v2', updatedAt: '2026-12-16T10:05:00Z' })
  let root: Root
  const tick = (ms = 10) => act(async () => vi.advanceTimersByTimeAsync(ms))
  const snap: HookSnap = { current: null }
  const show = (at: number, cards: PRInfo[], repo = REPO) => {
    const snaps = cards.map((_, i): HookSnap => (i === cards.length - 1 ? snap : { current: null }))
    const readers = cards.map((pr, i) =>
      createElement(HookProbe, {
        repo,
        pr,
        snap: snaps[i],
        prFetchedAt: i === 0 ? at : undefined
      })
    )
    act(() => root.render(createElement(Fragment, null, ...readers)))
    return snaps
  }
  const mountPR = async (pr: PRInfo, repo = REPO) => {
    show(Date.now(), [pr], repo)
    await tick()
  }
  const settle = (fn: () => void) => act(async () => (fn(), await vi.advanceTimersByTimeAsync(10)))
  const pumpUpdates = async (pr: PRInfo, count: number, stepMs = 5000) => {
    for (let i = 0; i < count; i++) {
      await tick(stepMs)
      await mountPR(pr)
    }
  }
  const budget = (rpc: number, run: Parameters<typeof checkReads>[1]) =>
    checkReads(rpc, (size, reads) => {
      act(() => root.render(null))
      workItemDetailsCache.clear()
      return run(size, reads)
    })
  const failure = new Error('transient details failure')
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
    const status = {
      protocolVersion: RUNTIME_PROTOCOL_VERSION,
      runtimeId: 'rt-legacy-1',
      capabilities: []
    }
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
        call: async ({ method, params }: { method: string; params?: unknown }) => {
          if (method === 'github.workItemDetails') {
            receivedParams.push(params)
            return { id: '2', ok: true, result: forkDetails }
          }
          return { id: '1', ok: true, result: method === 'status.get' ? status : null }
        }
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
    await mountPR(upstreamPR, pairedRepo)
    expect(snap.current?.details).toBeNull()
    expect(workItemDetailsCache.get(cacheKey)?.details).toBeNull()
    expect(snap.current?.error).toContain('upstream/app#42')
  })

  it.each(['settled', 'started', 'queued'])('isolates a %s read across account changes', (phase) =>
    budget(phase === 'queued' ? 3 : 2, async (size, reads) => {
      let user = 'alice'
      const account = () => ({ ...REPO, ghAccount: { host: 'github.com', user } })
      const gate = Promise.withResolvers<void>()
      const workItemDetails = async (args: { expectedGhAccount?: Repo['ghAccount'] | null }) => {
        const first = reads() === 1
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
      vi.stubGlobal('api', {
        ...window.api,
        gh: { ...window.api?.gh, workItemDetails: wrapIo('rpc', workItemDetails) }
      })
      const switchTo = async (login: string) => {
        user = login
        await mountPR(pr, account())
        return [reads(), snap.current?.details?.body]
      }
      const initial = phase === 'settled' ? 'read as alice' : undefined
      expect(await switchTo('alice')).toEqual([1, initial])
      expect(await switchTo('bob')).toEqual([2, 'read as bob'])
      for (let i = 0; i < size; i++) {
        await mountPR(pr, account())
      }
      await settle(() => gate.resolve())
      expect(snap.current?.details?.body).toBe('read as bob')
      await switchTo('alice')
      expect(snap.current?.details?.body).toBe('read as alice')
    })
  )

  it('binds setBody to its originating PR so a late save after switching A -> B patches A and leaves B untouched', () =>
    budget(3, async (size, reads) => {
      const d = detailsDriver((n) => makeDetails(makePR(n), `PR #${n} initial body`))
      const prB = makePR(99)
      const keyB = getSidebarWorkItemDetailsCacheKey(REPO, prB)
      await mountPR(pr)
      expect(snap.current?.details?.body).toBe('PR #42 initial body')
      const setBodyA = snap.current!.setBody

      await pumpUpdates(prB, size, 10)
      expect(snap.current?.details?.body).toBe('PR #99 initial body')

      const activeBReload = d.hold()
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
      await mountPR(pr)
      expect([reads(), snap.current?.details?.body]).toEqual([3, 'PR #42 saved late'])
    }))

  const card = (headSha: string, minute?: number) =>
    makePR(42, { headSha, updatedAt: minute == null ? undefined : `2026-12-16T10:0${minute}:00Z` })
  const start = card('start', 1)
  const push = card('push', 3)
  const older = card('older', 0)
  const middle = card('middle', 2)
  const unknown = card('unknown')
  const newer = card('newer', 4)
  it.each([
    // Latest card, other reader, first reply, final card, reads, already open.
    [start, older, start, start, 1],
    [start, middle, start, middle, 2],
    [start, card('equal', 1), start, card('equal', 1), 2],
    [start, unknown, start, unknown, 2],
    [start, newer, start, newer, 2],
    [push, older, older, push, 2],
    [push, middle, middle, push, 2],
    [push, middle, middle, push, 2, true],
    [push, card('equal', 3), push, card('equal', 3), 2],
    [push, unknown, push, unknown, 2],
    [push, newer, push, newer, 2]
  ] as const)('keeps the latest revision (%#)', (latest, join, reply, final, rpc, open?: boolean) =>
    budget(rpc, async (size) => {
      const first = detailsDriver(() => makeDetails(final)).hold()
      const prior = open ? Array<PRInfo>(size - 1).fill(start) : []
      show(1, [start, ...prior])
      await tick()
      show(2, [latest, ...prior])
      const readers = show(3, [latest, ...Array<PRInfo>(size - 1).fill(join)])
      await settle(() => first.resolve(makeDetails(reply)))
      expect(readers.map((r) => r.current?.details?.headSha)).toEqual(
        Array(size).fill(final.headSha)
      )
    })
  )

  it.each(['ok', 'reject'] as const)(
    'keeps one push follow-up when a second reader reports the original head again (%s)',
    (mode) =>
      budget(2, async (size, reads) => {
        const b = makePR(42, { headSha: 'sha-42-v2' })
        const d = detailsDriver(() => makeDetails(b, 'new'))
        const first = d.hold()
        show(1, [pr, pr])
        await tick()
        show(1, [pr, b])
        for (let i = 0; i < size; i++) {
          show(i + 2, [pr, b])
        }
        if (mode === 'reject') {
          d.read.mockRejectedValue(failure)
          await settle(() => first.reject(new Error('stale read failed')))
          show(Date.now(), [pr, b])
          await tick()
          expect([reads(), snap.current?.hasFailedRead]).toEqual([2, true])
        } else {
          await settle(() => first.resolve(makeDetails(pr, 'old')))
          expect([reads(), snap.current?.details?.body]).toEqual([2, 'new'])
        }
      })
  )

  it('fences failed warm revalidations across mounted prFetchedAt updates, preserves errors on null, and retires stale reads on setBody', () =>
    budget(7, async (size, reads) => {
      let bodyVersion = 'warm A'
      const d = detailsDriver((n) => makeDetails(makePR(n), bodyVersion))

      await mountPR(pr)
      expect([reads(), d.wakes(), snap.current?.details?.body]).toEqual([1, [undefined], 'warm A'])

      await tick(301_000)
      d.read.mockRejectedValueOnce(failure)
      await mountPR(pr)
      expect([reads(), snap.current?.details?.body]).toEqual([2, 'warm A'])
      expect(workItemDetailsCache.get(keyA)?.error).toContain('transient details failure')
      await pumpUpdates(pr, size)
      expect(reads()).toBe(2)

      d.read.mockResolvedValueOnce(null)
      await settle(() => snap.current?.reloadDetails())
      expect([reads(), d.wakes().at(-1), snap.current?.details?.body]).toEqual([3, true, 'warm A'])
      expect(workItemDetailsCache.get(keyA)?.error).toContain('transient details failure')
      await pumpUpdates(pr, size)
      expect(reads()).toBe(3)

      bodyVersion = 'recovered warm A'
      act(() => root.render(null))
      await tick(50)
      await mountPR(pr)
      expect([reads(), snap.current?.details?.body]).toEqual([4, 'recovered warm A'])
      expect(workItemDetailsCache.get(keyA)?.error).toBeUndefined()

      d.read.mockRejectedValueOnce(failure)
      await pumpUpdates(movedPR, size, 1_000)
      expect([reads(), snap.current?.hasFailedRead]).toEqual([5, true])

      bodyVersion = 'fresh body after save'
      const staleInFlight = d.hold()
      await act(async () => (snap.current?.reloadDetails(), await Promise.resolve()))
      const beforeSave = reads()
      act(() => snap.current?.setBody('edited body saved locally'))
      expect(snap.current?.details?.body).toBe('edited body saved locally')
      await settle(() => staleInFlight.resolve(makeDetails(movedPR, 'stale body before save')))
      expect(snap.current?.hasFailedRead).toBe(false)
      expect(reads()).toBe(beforeSave + 1)
      expect(snap.current?.details?.body).toBe('fresh body after save')
    }))

  it.each([
    ['cold', 'ok'],
    ['cold', 'reject'],
    ['cold', 'null'],
    ['warm', 'reject'],
    ['warm', 'null']
  ] as const)('follows an advanced PR head after a %s read settles as %s', (cache, mode) =>
    budget(cache === 'warm' ? 3 : 2, async (size, reads) => {
      let response = makeDetails(pr, 'warm body A')
      const d = detailsDriver(() => response)
      if (cache === 'warm') {
        await mountPR(pr)
        expect([reads(), snap.current?.details?.body]).toEqual([1, 'warm body A'])
        await tick(301_000)
      }

      response = makeDetails(movedPR, 'body for SHA B')
      const inFlightA = d.hold()
      const expectedWhilePending = cache === 'warm' ? 2 : 1
      await mountPR(pr)
      expect(reads()).toBe(expectedWhilePending)
      await pumpUpdates(movedPR, size, 10)
      expect(reads()).toBe(expectedWhilePending)
      if (mode === 'reject') {
        d.read.mockRejectedValue(failure)
      }
      if (mode === 'null') {
        d.read.mockResolvedValue(null)
      }
      await settle(() =>
        mode === 'reject'
          ? inFlightA.reject(new Error('failed A'))
          : inFlightA.resolve(mode === 'null' ? null : makeDetails(pr, 'stale body for SHA A'))
      )
      expect(reads()).toBe(expectedWhilePending + 1)
      if (mode === 'ok') {
        expect(snap.current?.details).toEqual(response)
      } else {
        await pumpUpdates(movedPR, size)
        expect(reads()).toBe(expectedWhilePending + 1)
      }
    })
  )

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
