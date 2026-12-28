// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { workItemDetailsCache } from '@/lib/work-items/github/work-item-details-cache'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import { RUNTIME_PROTOCOL_VERSION } from '#shared/remote-runtime/protocol/protocol-version'
import type { Repo } from '#shared/repository/repo-types'
import {
  derivePullRequestSidebarDetailsState,
  type SidebarDetailDerivationInput
} from './pull-request-sidebar-detail-state'
import {
  getSidebarWorkItemDetailsCacheKey,
  refreshPullRequestSidebarDetails,
  usePullRequestSidebarDetails
} from './use-pull-request-sidebar-details'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const baseInput: SidebarDetailDerivationInput = {
  isGitHub: true,
  details: null,
  detailsLoading: true,
  detailsError: null,
  reviewDecision: null,
  checks: [],
  gitLabPipelineCheck: null,
  checksLoaded: false,
  checksLoading: true,
  coldChecks: true,
  checksError: null,
  commentsCount: 0,
  commentsLoaded: false,
  commentsLoading: true,
  coldComments: true,
  commentsError: null
}
const settledInput: SidebarDetailDerivationInput = {
  ...baseInput,
  detailsLoading: false,
  checksLoaded: true,
  checksLoading: false,
  coldChecks: false,
  commentsLoaded: true,
  commentsLoading: false,
  coldComments: false
}
const REPO: Repo = {
  id: 'repo-sidebar-details-1',
  path: '/workspace/acme/app',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 0,
  executionHostId: 'local'
}
const PR_REPO = { host: 'github.com', owner: 'acme', repo: 'app' }
const makePR = (number: number, ov: Partial<PRInfo> = {}): PRInfo => ({
  number,
  title: `PR #${number}`,
  state: 'open',
  url: `https://github.com/acme/app/pull/${number}`,
  checksStatus: 'success',
  updatedAt: '2026-12-16T10:00:00Z',
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  headSha: `sha-${number}-v1`,
  prRepo: PR_REPO,
  ...ov
})
const makeDetails = (
  pr: PRInfo,
  body = 'PR description body',
  itemOv: Partial<GitHubWorkItemDetails['item']> = {}
): GitHubWorkItemDetails => ({
  body,
  comments: [],
  timelineItems: [],
  headSha: pr.headSha,
  item: {
    id: `${pr.prRepo?.owner ?? 'acme'}/${pr.prRepo?.repo ?? 'app'}#${pr.number}`,
    type: 'pr',
    number: pr.number,
    title: pr.title,
    state: pr.state === 'draft' ? 'open' : pr.state,
    url: pr.url,
    author: 'alex',
    updatedAt: pr.updatedAt ?? '2026-12-16T10:00:00Z',
    createdAt: '2026-12-16T09:00:00Z',
    headSha: pr.headSha,
    prRepo: pr.prRepo,
    changedFiles: 3,
    additions: 40,
    deletions: 12,
    labels: ['bug'],
    ...itemOv
  }
})
const sampleDetails = makeDetails(makePR(482, { title: 'Retry worker' }), 'Adds backoff', {
  changedFiles: 4,
  additions: 120,
  deletions: 18,
  reviewDecision: 'APPROVED',
  latestReviews: [{ login: 'alex-rev', state: 'APPROVED' }],
  reviewRequests: [],
  labels: ['sync']
})

describe('derivePullRequestSidebarDetailsState', () => {
  it('marks every detail loading while fetches are in flight, never empty', () => {
    const r = derivePullRequestSidebarDetailsState(baseInput)
    expect(
      [r.changes, r.reviewers, r.description, r.checks, r.activity].map((s) => s.status)
    ).toEqual(['loading', 'loading', 'loading', 'loading', 'loading'])
  })

  it('derives empty states only after real loads complete with no data', () => {
    const emptyDetails = makeDetails(makePR(482), '   ', {
      changedFiles: undefined,
      additions: undefined,
      deletions: undefined,
      reviewDecision: null,
      latestReviews: [],
      reviewRequests: []
    })
    const r = derivePullRequestSidebarDetailsState({ ...settledInput, details: emptyDetails })
    expect([r.changes, r.description, r.checks, r.activity]).toEqual([
      {
        status: 'loaded',
        data: { changedFiles: null, additions: null, deletions: null },
        empty: true
      },
      { status: 'loaded', data: { body: '   ', bodyImageUrls: undefined }, empty: true },
      { status: 'loaded', data: { count: 0 }, empty: true },
      { status: 'loaded', data: { hasComments: false, hasTimeline: false }, empty: true }
    ])
    expect(r.reviewers).toMatchObject({ status: 'loaded', empty: true })
  })

  it('derives loaded non-empty data and error states independently per detail', () => {
    const r = derivePullRequestSidebarDetailsState({
      ...settledInput,
      details: sampleDetails,
      checks: [
        {
          name: 'lint',
          status: 'completed',
          conclusion: 'success',
          url: 'https://github.com/acme/app/runs/1'
        }
      ],
      commentsCount: 2
    })
    expect([r.changes, r.checks, r.activity]).toEqual([
      { status: 'loaded', data: { changedFiles: 4, additions: 120, deletions: 18 }, empty: false },
      { status: 'loaded', data: { count: 1 }, empty: false },
      { status: 'loaded', data: { hasComments: true, hasTimeline: false }, empty: false }
    ])
    expect([r.reviewers, r.description]).toMatchObject([
      { status: 'loaded', empty: false },
      { status: 'loaded', empty: false }
    ])

    const err = derivePullRequestSidebarDetailsState({
      ...settledInput,
      detailsError: 'network down',
      checksError: 'checks failed',
      commentsError: 'comments failed'
    })
    expect([err.changes, err.reviewers, err.description, err.checks, err.activity]).toEqual([
      { status: 'error', message: 'network down' },
      { status: 'error', message: 'network down' },
      { status: 'error', message: 'network down' },
      { status: 'error', message: 'checks failed' },
      { status: 'error', message: 'comments failed' }
    ])
  })
})

type HookSnap = { current: ReturnType<typeof usePullRequestSidebarDetails> | null }
function HookProbe(p: {
  repo: Repo | null
  pr: PRInfo | null
  visible: boolean
  prFetchedAt?: number
  snap: HookSnap
}): null {
  p.snap.current = usePullRequestSidebarDetails(p.repo, p.pr, p.visible, p.prFetchedAt)
  return null
}

describe('usePullRequestSidebarDetails target validation, save isolation, and race fencing', () => {
  let container: HTMLDivElement
  let root: Root
  const renderHook = (
    repo: Repo | null,
    pr: PRInfo | null,
    snap: HookSnap,
    visible = true,
    prFetchedAt?: number
  ) =>
    act(() =>
      root.render(pr ? createElement(HookProbe, { repo, pr, visible, prFetchedAt, snap }) : null)
    )
  const tick = (ms = 10) => act(async () => vi.advanceTimersByTimeAsync(ms))
  const mountPR = async (
    pr: PRInfo | null,
    snap: HookSnap,
    visible = true,
    repo: Repo | null = REPO
  ) => {
    renderHook(repo, pr, snap, visible, Date.now())
    await tick()
  }
  const settle = (fn: () => void) => act(async () => (fn(), await vi.advanceTimersByTimeAsync(10)))
  const stubGhDetails = (
    fn: (args: { number: number; wakeWslDistro?: boolean }) => Promise<GitHubWorkItemDetails | null>
  ) =>
    vi.stubGlobal('api', { ...window.api, gh: { ...window.api?.gh, workItemDetails: vi.fn(fn) } })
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
    stubGhDetails(async ({ number, wakeWslDistro }) => {
      state.calls += 1
      state.wakeFlags.push(wakeWslDistro)
      if (state.held) {
        const p = state.held
        state.held = null
        return p.promise
      }
      if (state.mode === 'reject') {
        throw new Error('transient details failure')
      }
      return state.mode === 'null' ? null : resolveOk(number)
    })
    return state
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-16T12:00:00Z'))
    workItemDetailsCache.clear()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    workItemDetailsCache.clear()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('rejects mismatched fork/app#42 details returned for upstream/app#42 on a legacy paired server', async () => {
    const pairedRepo: Repo = {
      ...REPO,
      id: 'repo-paired-legacy',
      executionHostId: 'runtime:env-legacy-details-target'
    }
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
    expect([
      workItemDetailsCache.get(cacheKey)?.details,
      workItemDetailsCache.get(cacheKey)?.error
    ]).toEqual([null, expect.stringContaining('upstream/app#42')])

    workItemDetailsCache.clear()
    const snap: HookSnap = { current: null }
    await mountPR(upstreamPR, snap, true, pairedRepo)
    expect([snap.current?.details, workItemDetailsCache.get(cacheKey)?.details]).toEqual([
      null,
      null
    ])
    expect(snap.current?.error).toContain('upstream/app#42')
  })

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
    expect(snap.current?.details?.body).toBe('PR #42 saved late')
  })

  it('owes one follow-up details read when the PR card advances from SHA A to SHA B while A is in flight', async () => {
    const prA = makePR(42, { headSha: 'sha-42-v1', updatedAt: '2026-12-16T10:00:00Z' })
    const prB = makePR(42, { headSha: 'sha-42-v2', updatedAt: '2026-12-16T10:05:00Z' })
    const d = createDetailsDriver(() => makeDetails(prB, 'body for SHA B'))
    const inFlightA = (d.held = Promise.withResolvers<GitHubWorkItemDetails | null>())
    const snap: HookSnap = { current: null }
    await mountPR(prA, snap)
    expect(d.calls).toBe(1)
    await tick(1_000)
    renderHook(REPO, prB, snap, true, Date.now())
    await tick(2_000)
    expect(d.calls).toBe(1)
    await settle(() => inFlightA.resolve(makeDetails(prA, 'stale body for SHA A')))
    expect([d.calls, snap.current?.details?.body, snap.current?.details?.headSha]).toEqual([
      2,
      'body for SHA B',
      'sha-42-v2'
    ])
  })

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
    renderHook(REPO, null, snap, false)
    await tick(50)
    await mountPR(prA, snap)
    expect([d.calls, snap.current?.details?.body, workItemDetailsCache.get(keyA)?.error]).toEqual([
      4,
      'recovered warm A',
      undefined
    ])

    d.mode = 'reject'
    const movedPR = makePR(42, { headSha: 'sha-42-v2', updatedAt: '2026-12-16T10:05:00Z' })
    await pumpUpdates(movedPR, snap, 4, 1_000)
    expect(d.calls).toBe(5)

    d.mode = 'ok'
    bodyVersion = 'fresh body after save'
    const staleInFlight = (d.held = Promise.withResolvers<GitHubWorkItemDetails | null>())
    await act(async () => (snap.current?.reloadDetails(), await Promise.resolve()))
    const beforeSave = d.calls
    act(() => snap.current?.setBody('edited body saved locally'))
    expect(snap.current?.details?.body).toBe('edited body saved locally')
    await settle(() => staleInFlight.resolve(makeDetails(movedPR, 'stale body before save')))
    expect([d.calls, snap.current?.details?.body]).toEqual([
      beforeSave + 1,
      'fresh body after save'
    ])
  })

  it.each(['reject', 'null'] as const)(
    'does not suppress the first read of newer SHA B when an in-flight read of A settles as %s (warm and cold)',
    async (failureMode) => {
      const prA = makePR(42, { headSha: 'sha-42-v1', updatedAt: '2026-12-16T10:00:00Z' })
      const prB = makePR(42, { headSha: 'sha-42-v2', updatedAt: '2026-12-16T10:05:00Z' })
      const d = createDetailsDriver(() => makeDetails(prA, 'warm body A'))
      const snap: HookSnap = { current: null }
      const runAdvanceAndFail = async (expectedAfterA: number) => {
        const inflightA = (d.held = Promise.withResolvers<GitHubWorkItemDetails | null>())
        await mountPR(prA, snap)
        expect(d.calls).toBe(expectedAfterA)
        await tick(1_000)
        await mountPR(prB, snap)
        expect(d.calls).toBe(expectedAfterA)
        d.mode = failureMode
        await settle(() =>
          failureMode === 'reject'
            ? inflightA.reject(new Error('failed A'))
            : inflightA.resolve(null)
        )
        expect(d.calls).toBe(expectedAfterA + 1)
        await pumpUpdates(prB, snap)
        expect(d.calls).toBe(expectedAfterA + 1)
      }

      await mountPR(prA, snap)
      expect([d.calls, snap.current?.details?.body]).toEqual([1, 'warm body A'])
      await tick(301_000)
      await runAdvanceAndFail(2)

      renderHook(REPO, null, snap, false)
      workItemDetailsCache.clear()
      d.calls = 0
      await runAdvanceAndFail(1)
    }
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
