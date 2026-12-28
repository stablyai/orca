// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { workItemDetailsCache } from '@/components/github-item-dialog/load-item-details/work-item-details-cache'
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

const sampleDetails: GitHubWorkItemDetails = {
  body: 'Adds backoff',
  comments: [],
  timelineItems: [],
  item: {
    id: 'acme/app#482',
    type: 'pr',
    number: 482,
    title: 'Retry worker',
    state: 'open',
    url: 'https://github.com/acme/app/pull/482',
    author: 'dev-one',
    updatedAt: '2026-12-15T12:00:00Z',
    createdAt: '2026-12-15T10:00:00Z',
    changedFiles: 4,
    additions: 120,
    deletions: 18,
    reviewDecision: 'APPROVED',
    latestReviews: [{ login: 'alex-rev', state: 'APPROVED' }],
    reviewRequests: [],
    labels: ['sync']
  }
}

describe('derivePullRequestSidebarDetailsState', () => {
  it('marks every detail loading while fetches are in flight, never empty', () => {
    const res = derivePullRequestSidebarDetailsState(baseInput)
    expect([
      res.changes.status,
      res.reviewers.status,
      res.description.status,
      res.checks.status,
      res.activity.status
    ]).toEqual(['loading', 'loading', 'loading', 'loading', 'loading'])
  })

  it('derives empty states only after real loads complete with no data', () => {
    const emptyDetails: GitHubWorkItemDetails = {
      ...sampleDetails,
      body: '   ',
      item: {
        ...sampleDetails.item,
        changedFiles: undefined,
        additions: undefined,
        deletions: undefined,
        reviewDecision: null,
        latestReviews: [],
        reviewRequests: []
      }
    }
    const res = derivePullRequestSidebarDetailsState({ ...settledInput, details: emptyDetails })
    expect(res.changes).toEqual({
      status: 'loaded',
      data: { changedFiles: null, additions: null, deletions: null },
      empty: true
    })
    expect(res.reviewers).toMatchObject({ status: 'loaded', empty: true })
    expect(res.description).toEqual({
      status: 'loaded',
      data: { body: '   ', bodyImageUrls: undefined },
      empty: true
    })
    expect(res.checks).toEqual({ status: 'loaded', data: { count: 0 }, empty: true })
    expect(res.activity).toEqual({
      status: 'loaded',
      data: { hasComments: false, hasTimeline: false },
      empty: true
    })
  })

  it('derives loaded non-empty data and error states independently per detail', () => {
    const check = {
      name: 'lint',
      status: 'completed' as const,
      conclusion: 'success' as const,
      url: 'https://github.com/acme/app/runs/1'
    }
    const loaded = derivePullRequestSidebarDetailsState({
      ...settledInput,
      details: sampleDetails,
      checks: [check],
      commentsCount: 2
    })
    expect(loaded.changes).toEqual({
      status: 'loaded',
      data: { changedFiles: 4, additions: 120, deletions: 18 },
      empty: false
    })
    expect(loaded.reviewers).toMatchObject({ status: 'loaded', empty: false })
    expect(loaded.description).toMatchObject({ status: 'loaded', empty: false })
    expect(loaded.checks).toEqual({ status: 'loaded', data: { count: 1 }, empty: false })
    expect(loaded.activity).toEqual({
      status: 'loaded',
      data: { hasComments: true, hasTimeline: false },
      empty: false
    })

    const errored = derivePullRequestSidebarDetailsState({
      ...settledInput,
      detailsError: 'network down',
      checksError: 'checks failed',
      commentsError: 'comments failed'
    })
    expect([
      errored.changes,
      errored.reviewers,
      errored.description,
      errored.checks,
      errored.activity
    ]).toEqual([
      { status: 'error', message: 'network down' },
      { status: 'error', message: 'network down' },
      { status: 'error', message: 'network down' },
      { status: 'error', message: 'checks failed' },
      { status: 'error', message: 'comments failed' }
    ])
  })
})

const REPO: Repo = {
  id: 'repo-sidebar-details-1',
  path: '/workspace/acme/app',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 0,
  executionHostId: 'local'
}
const PR_REPO = { host: 'github.com', owner: 'acme', repo: 'app' }

function makePR(number: number, overrides: Partial<PRInfo> = {}): PRInfo {
  return {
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
    ...overrides
  }
}

function makeDetails(pr: PRInfo, body = 'PR description body'): GitHubWorkItemDetails {
  return {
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
      labels: ['bug']
    }
  }
}

type HookSnap = { current: ReturnType<typeof usePullRequestSidebarDetails> | null }

function HookProbe(props: {
  repo: Repo | null
  pr: PRInfo | null
  visible: boolean
  prFetchedAt?: number
  snap: HookSnap
}): null {
  props.snap.current = usePullRequestSidebarDetails(
    props.repo,
    props.pr,
    props.visible,
    props.prFetchedAt
  )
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
  ) => {
    act(() => {
      root.render(pr ? createElement(HookProbe, { repo, pr, visible, prFetchedAt, snap }) : null)
    })
  }
  const tick = (ms = 10) => act(async () => vi.advanceTimersByTimeAsync(ms))
  const stubGhDetails = (
    fn: (args: { number: number; wakeWslDistro?: boolean }) => Promise<GitHubWorkItemDetails | null>
  ) =>
    vi.stubGlobal('api', { ...window.api, gh: { ...window.api?.gh, workItemDetails: vi.fn(fn) } })
  const pumpUpdates = async (pr: PRInfo, snap: HookSnap, count = 3, stepMs = 5_000) => {
    for (let i = 0; i < count; i += 1) {
      await tick(stepMs)
      renderHook(REPO, pr, snap, true, Date.now())
      await tick()
    }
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
    const upstreamRepo = { host: 'github.com', owner: 'upstream', repo: 'app' }
    const forkRepo = { host: 'github.com', owner: 'fork', repo: 'app' }
    const pairedRepo: Repo = {
      ...REPO,
      id: 'repo-paired-legacy',
      executionHostId: 'runtime:env-legacy-details-target'
    }
    const upstreamPR = makePR(42, {
      url: 'https://github.com/upstream/app/pull/42',
      prRepo: upstreamRepo
    })
    const forkDetails = makeDetails(
      makePR(42, { url: 'https://github.com/fork/app/pull/42', prRepo: forkRepo }),
      'wrong fork body'
    )
    const receivedParams: unknown[] = []
    vi.stubGlobal('api', {
      ...window.api,
      runtimeEnvironments: {
        ...window.api?.runtimeEnvironments,
        call: vi.fn(async ({ method, params }: { method: string; params?: unknown }) => {
          if (method === 'status.get') {
            return {
              id: '1',
              ok: true,
              result: {
                protocolVersion: RUNTIME_PROTOCOL_VERSION,
                runtimeId: 'rt-legacy-1',
                capabilities: []
              }
            }
          }
          if (method === 'github.workItemDetails') {
            receivedParams.push(params)
            return { id: '2', ok: true, result: forkDetails }
          }
          return { id: '3', ok: true, result: null }
        })
      }
    })

    const cacheKey = getSidebarWorkItemDetailsCacheKey(pairedRepo, upstreamPR)
    await refreshPullRequestSidebarDetails(pairedRepo, upstreamPR)
    expect(receivedParams).toHaveLength(1)
    expect(receivedParams[0]).not.toHaveProperty('ownerRepo')
    expect(workItemDetailsCache.get(cacheKey)?.details).toBeNull()
    expect(workItemDetailsCache.get(cacheKey)?.error).toContain('upstream/app#42')

    workItemDetailsCache.clear()
    const snap: HookSnap = { current: null }
    renderHook(pairedRepo, upstreamPR, snap, true, Date.now())
    await tick()
    expect(snap.current?.details).toBeNull()
    expect(snap.current?.error).toContain('upstream/app#42')
    expect(workItemDetailsCache.get(cacheKey)?.details).toBeNull()
  })

  it('binds setBody to its originating PR so a late save after switching A -> B patches A and leaves B untouched', async () => {
    let pendingBReload: PromiseWithResolvers<GitHubWorkItemDetails | null> | null = null
    stubGhDetails(async ({ number }) => {
      if (number === 99 && pendingBReload) {
        const p = pendingBReload
        pendingBReload = null
        return p.promise
      }
      return makeDetails(makePR(number), `PR #${number} initial body`)
    })
    const [prA, prB] = [makePR(42), makePR(99)]
    const [keyA, keyB] = [
      getSidebarWorkItemDetailsCacheKey(REPO, prA),
      getSidebarWorkItemDetailsCacheKey(REPO, prB)
    ]
    const snap: HookSnap = { current: null }

    renderHook(REPO, prA, snap, true, Date.now())
    await tick()
    expect(snap.current?.details?.body).toBe('PR #42 initial body')
    const setBodyA = snap.current!.setBody

    renderHook(REPO, prB, snap, true, Date.now())
    await tick()
    expect(snap.current?.details?.body).toBe('PR #99 initial body')

    const activeBReload = (pendingBReload = Promise.withResolvers<GitHubWorkItemDetails | null>())
    await act(async () => {
      snap.current?.reloadDetails()
      await Promise.resolve()
    })
    const bPendingBefore = workItemDetailsCache.get(keyB)?.pending
    expect(bPendingBefore).toBeDefined()

    act(() => setBodyA('PR #42 saved late'))
    expect([
      snap.current?.details?.body,
      workItemDetailsCache.get(keyB)?.pending,
      workItemDetailsCache.get(keyA)?.details?.body
    ]).toEqual(['PR #99 initial body', bPendingBefore, 'PR #42 saved late'])

    await act(async () => {
      activeBReload.resolve(makeDetails(prB, 'PR #99 refreshed body'))
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(snap.current?.details?.body).toBe('PR #99 refreshed body')

    renderHook(REPO, prA, snap, true, Date.now())
    await tick()
    expect(snap.current?.details?.body).toBe('PR #42 saved late')
  })

  it('owes one follow-up details read when the PR card advances from SHA A to SHA B while A is in flight', async () => {
    const prA = makePR(42, { headSha: 'sha-42-v1', updatedAt: '2026-12-16T10:00:00Z' })
    const prB = makePR(42, { headSha: 'sha-42-v2', updatedAt: '2026-12-16T10:05:00Z' })
    const inFlightA = Promise.withResolvers<GitHubWorkItemDetails | null>()
    let calls = 0
    stubGhDetails(async () =>
      ++calls === 1 ? inFlightA.promise : makeDetails(prB, 'body for SHA B')
    )
    const snap: HookSnap = { current: null }

    renderHook(REPO, prA, snap, true, Date.now())
    await tick()
    expect(calls).toBe(1)

    await tick(1_000)
    renderHook(REPO, prB, snap, true, Date.now())
    await tick(2_000)
    expect(calls).toBe(1)

    await act(async () => {
      inFlightA.resolve(makeDetails(prA, 'stale body for SHA A'))
      await vi.advanceTimersByTimeAsync(10)
    })
    expect([calls, snap.current?.details?.body, snap.current?.details?.headSha]).toEqual([
      2,
      'body for SHA B',
      'sha-42-v2'
    ])
  })

  it('fences failed warm revalidations across mounted prFetchedAt updates, preserves errors on null, and retires stale reads on setBody', async () => {
    let mode: 'ok' | 'reject' | 'null' = 'ok'
    let bodyVersion = 'warm A'
    let held: PromiseWithResolvers<GitHubWorkItemDetails | null> | null = null
    const wakeFlags: (boolean | undefined)[] = []
    let calls = 0
    stubGhDetails(async ({ number, wakeWslDistro }) => {
      calls += 1
      wakeFlags.push(wakeWslDistro)
      if (held) {
        const p = held
        held = null
        return p.promise
      }
      if (mode === 'reject') {
        throw new Error('transient details failure')
      }
      return mode === 'null' ? null : makeDetails(makePR(number), bodyVersion)
    })
    const prA = makePR(42)
    const keyA = getSidebarWorkItemDetailsCacheKey(REPO, prA)
    const snap: HookSnap = { current: null }

    renderHook(REPO, prA, snap, true, Date.now())
    await tick()
    expect([calls, wakeFlags, snap.current?.details?.body]).toEqual([1, [undefined], 'warm A'])

    await tick(301_000)
    mode = 'reject'
    renderHook(REPO, prA, snap, true, Date.now())
    await tick()
    expect([calls, snap.current?.details?.body]).toEqual([2, 'warm A'])
    expect(workItemDetailsCache.get(keyA)?.error).toContain('transient details failure')
    await pumpUpdates(prA, snap)
    expect(calls).toBe(2)

    mode = 'null'
    act(() => snap.current?.reloadDetails())
    await tick()
    expect([calls, wakeFlags.at(-1), snap.current?.details?.body]).toEqual([3, true, 'warm A'])
    expect(workItemDetailsCache.get(keyA)?.error).toContain('transient details failure')
    await pumpUpdates(prA, snap)
    expect(calls).toBe(3)

    mode = 'ok'
    bodyVersion = 'recovered warm A'
    renderHook(REPO, null, snap, false)
    await tick(50)
    renderHook(REPO, prA, snap, true, Date.now())
    await tick()
    expect([calls, snap.current?.details?.body, workItemDetailsCache.get(keyA)?.error]).toEqual([
      4,
      'recovered warm A',
      undefined
    ])

    mode = 'reject'
    const movedPR = makePR(42, { headSha: 'sha-42-v2', updatedAt: '2026-12-16T10:05:00Z' })
    await pumpUpdates(movedPR, snap, 4, 1_000)
    expect(calls).toBe(5)

    mode = 'ok'
    bodyVersion = 'fresh body after save'
    const staleInFlight = (held = Promise.withResolvers<GitHubWorkItemDetails | null>())
    await act(async () => {
      snap.current?.reloadDetails()
      await Promise.resolve()
    })
    const beforeSave = calls
    act(() => snap.current?.setBody('edited body saved locally'))
    expect(snap.current?.details?.body).toBe('edited body saved locally')
    await act(async () => {
      staleInFlight.resolve(makeDetails(movedPR, 'stale body before save'))
      await vi.advanceTimersByTimeAsync(10)
    })
    expect([calls, snap.current?.details?.body]).toEqual([beforeSave + 1, 'fresh body after save'])
  })

  it.each(['reject', 'null'] as const)(
    'does not suppress the first read of newer SHA B when an in-flight read of A settles as %s (warm and cold)',
    async (failureMode) => {
      const prA = makePR(42, { headSha: 'sha-42-v1', updatedAt: '2026-12-16T10:00:00Z' })
      const prB = makePR(42, { headSha: 'sha-42-v2', updatedAt: '2026-12-16T10:05:00Z' })
      let mode: 'ok' | 'reject' | 'null' = 'ok'
      let held: PromiseWithResolvers<GitHubWorkItemDetails | null> | null = null
      let calls = 0
      stubGhDetails(async () => {
        calls += 1
        if (held) {
          const p = held
          held = null
          return p.promise
        }
        if (mode === 'reject') {
          throw new Error('transient details failure')
        }
        return mode === 'null' ? null : makeDetails(prA, 'warm body A')
      })
      const snap: HookSnap = { current: null }
      const runAdvanceAndFail = async (expectedAfterA: number) => {
        const inflightA = (held = Promise.withResolvers<GitHubWorkItemDetails | null>())
        renderHook(REPO, prA, snap, true, Date.now())
        await tick()
        expect(calls).toBe(expectedAfterA)
        await tick(1_000)
        renderHook(REPO, prB, snap, true, Date.now())
        await tick()
        expect(calls).toBe(expectedAfterA)
        mode = failureMode
        await act(async () => {
          if (failureMode === 'reject') {
            inflightA.reject(new Error('failed A'))
          } else {
            inflightA.resolve(null)
          }
          await vi.advanceTimersByTimeAsync(10)
        })
        expect(calls).toBe(expectedAfterA + 1)
        await pumpUpdates(prB, snap)
        expect(calls).toBe(expectedAfterA + 1)
      }

      renderHook(REPO, prA, snap, true, Date.now())
      await tick()
      expect([calls, snap.current?.details?.body]).toEqual([1, 'warm body A'])
      await tick(301_000)
      await runAdvanceAndFail(2)

      renderHook(REPO, null, snap, false)
      workItemDetailsCache.clear()
      calls = 0
      await runAdvanceAndFail(1)
    }
  )
})
