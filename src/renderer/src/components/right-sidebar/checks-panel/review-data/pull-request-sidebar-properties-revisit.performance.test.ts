// @vitest-environment happy-dom

/**
 * Perf contract guarding hosted review properties revisit caching, demand-gated non-blocking Refresh, and scale (#71698).
 * scale=src/renderer/src/components/right-sidebar/checks-panel/review-data/pull-request-sidebar-properties-revisit.performance.test.ts@10:2,100:2
 *
 * Returning to a cached PR inside 15s keeps total details + properties reads at 2 across 10 and 100
 * cycles with 0 extra card/checks/comments reads and 0 skeletons; unobserved Refresh issues 0 properties
 * reads and 0 listener broadcasts across 10 and 100 clicks.
 */

import { act, createElement, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { workItemDetailsCache } from '@/lib/work-items/github/work-item-details-cache'
import {
  getHostedReviewPropertiesCacheKey,
  hasHostedReviewPropertiesSubscriber,
  hostedReviewPropertiesCache,
  readHostedReviewProperties,
  subscribeHostedReviewPropertiesKey
} from '@/runtime/source-control/reviews/hosted-review-properties-client'
import { useAppStore } from '@/store/index'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { getGitHubPRCacheKey } from '#shared/github/cache/github-cache-key'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import type { Repo } from '#shared/repository/repo-types'
import type { HostedReviewPropertiesResult } from '#shared/rpc-contract/source-control/hosted-review-params'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import type { Worktree } from '#shared/worktree/types'
import { useChecksPanelGroups } from '../ChecksPanel'
import type { ChecksPanelGroups } from '../panel/panel-groups'
import { useHostedReviewAccess } from './use-hosted-review-access'
import { usePullRequestSidebarDetails } from './use-pull-request-sidebar-details'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const REPO: Repo = {
  id: 'repo-properties-revisit-1',
  path: '/workspace/acme/app',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 0,
  executionHostId: 'local'
}
const PR_REPO = { host: 'github.com', owner: 'acme', repo: 'app' }
const ALWAYS_CONFIRM = async () => true
const PROPS: HostedReviewPropertiesResult = {
  canClose: true,
  canReopen: false,
  canChangeDraft: true,
  canEditLabels: true,
  labels: [{ name: 'bug', color: 'd73a4a' }],
  canRequestReviewers: true,
  allowsMultipleReviewers: true,
  reviewers: [{ kind: 'user', login: 'rev1', avatarUrl: '', id: 11, requested: false, state: null }]
}
const prKey = (branch: string) =>
  getGitHubPRCacheKey(REPO.path, REPO.id, branch, null, null, REPO.executionHostId, true)
const ghPropKey = (number: number) =>
  getHostedReviewPropertiesCacheKey(REPO, { provider: 'github', number, prRepo: PR_REPO })

const makeWt = (id: string, branch: string, head = 'head-1'): Worktree => ({
  id,
  repoId: REPO.id,
  path: `${REPO.path}/${id}`,
  head,
  branch: `refs/heads/${branch}`,
  isBare: false,
  isMainWorktree: false,
  displayName: id,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  hostId: 'local',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null
})
const makePR = (number: number, overrides: Partial<PRInfo> = {}): PRInfo => ({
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
})
const makeDetails = (pr: PRInfo): GitHubWorkItemDetails => ({
  body: 'PR body',
  comments: [],
  timelineItems: [],
  headSha: pr.headSha,
  item: {
    id: `acme/app#${pr.number}`,
    type: 'pr',
    number: pr.number,
    title: pr.title,
    state: pr.state === 'draft' ? 'open' : pr.state,
    url: pr.url,
    author: 'alex',
    updatedAt: pr.updatedAt ?? '2026-12-16T10:00:00Z',
    createdAt: '2026-12-16T09:00:00Z',
    headSha: pr.headSha,
    changedFiles: 3,
    additions: 40,
    deletions: 12,
    labels: ['bug']
  }
})

function setupHarness(options?: {
  propertiesDelay?: () => Promise<HostedReviewPropertiesResult>
  onEnqueuePRRefresh?: (args: { candidate?: { cacheKey?: string } }) => void | Promise<void>
  hostedReviewForBranch?: () => Promise<HostedReviewInfo | null>
}) {
  const c = { card: 0, checks: 0, comments: 0, details: 0, props: 0 }
  let activeMutated = 0
  let heldDetails: PromiseWithResolvers<GitHubWorkItemDetails | null> | null = null
  let heldProps: PromiseWithResolvers<HostedReviewPropertiesResult> | null = null
  const upstream = { hasUpstream: true, ahead: 0, behind: 0 }
  const statusFor = (worktreePath?: string) => {
    const wt = worktreePath
      ? Object.values(useAppStore.getState().worktreesByRepo)
          .flat()
          .find((w) => w.path === worktreePath)
      : undefined
    return {
      entries: [],
      branch: wt?.branch?.replace(/^refs\/heads\//, '') ?? 'feature-42',
      head: wt?.head ?? 'head-1',
      upstreamStatus: upstream
    }
  }
  vi.stubGlobal('api', {
    ...window.api,
    gh: {
      ...window.api?.gh,
      prForBranch: vi.fn(async () => ((c.card += 1), makePR(42))),
      enqueuePRRefresh: vi.fn(async (args?: { candidate?: { cacheKey?: string } }) => {
        c.card += 1
        await options?.onEnqueuePRRefresh?.(args ?? {})
        return { kind: 'queued' as const }
      }),
      prChecks: vi.fn(async () => ((c.checks += 1), [])),
      prComments: vi.fn(async () => ((c.comments += 1), [])),
      workItemDetails: vi.fn(async ({ number }: { number: number }) => {
        c.details += 1
        return heldDetails ? heldDetails.promise : makeDetails(makePR(number))
      }),
      onWorkItemMutated: vi.fn(() => {
        activeMutated += 1
        let active = true
        return () => active && ((active = false), (activeMutated -= 1))
      })
    },
    gl: {
      ...window.api?.gl,
      mrPipeline: vi.fn(async () => null),
      mrDiscussions: vi.fn(async () => [])
    },
    git: {
      ...window.api?.git,
      status: vi.fn(async (a?: { worktreePath?: string }) => statusFor(a?.worktreePath)),
      getUpstreamStatus: vi.fn(async () => upstream)
    },
    hostedReview: {
      ...window.api?.hostedReview,
      getCreationEligibility: vi.fn(async () => ({
        provider: 'github' as const,
        review: { number: 42, url: 'https://github.com/acme/app/pull/42' },
        canCreate: false,
        blockedReason: 'existing_review' as const,
        nextAction: 'open_existing_review' as const,
        reviewLookupOutcome: 'found' as const
      })),
      forBranch: vi.fn(async () =>
        options?.hostedReviewForBranch ? options.hostedReviewForBranch() : null
      )
    },
    runtime: {
      call: vi.fn(async ({ method }: { method: string }) => {
        if (method === 'hostedReview.properties') {
          c.props += 1
          const result = heldProps
            ? await heldProps.promise
            : options?.propertiesDelay
              ? await options.propertiesDelay()
              : PROPS
          return { id: 'prop', ok: true, result }
        }
        const result =
          method === 'git.status' ? statusFor() : method === 'git.upstreamStatus' ? upstream : null
        return { id: '1', ok: true, result }
      })
    }
  })
  return {
    c,
    getActiveMutated: () => activeMutated,
    holdDetails: () => (heldDetails = Promise.withResolvers<GitHubWorkItemDetails | null>()),
    releaseDetails: () => (heldDetails = null),
    holdProps: () => (heldProps = Promise.withResolvers<HostedReviewPropertiesResult>()),
    releaseProps: () => (heldProps = null)
  }
}

function seedStore(worktrees: Worktree[], prs: [string, PRInfo | null][]): void {
  const fetchedAt = Date.now()
  useAppStore.setState({
    repos: [REPO],
    worktreesByRepo: { [REPO.id]: worktrees },
    prCache: Object.fromEntries(prs.map(([b, pr]) => [prKey(b), { data: pr, fetchedAt }])),
    checksCache: {},
    commentsCache: {},
    hostedReviewCache: {},
    prRefreshStates: {}
  })
}

type Obs = {
  sk: [number, number, number, number]
  groups: ChecksPanelGroups | null
  access: ReturnType<typeof useHostedReviewAccess> | null
}
const makeObs = (): Obs => ({ sk: [0, 0, 0, 0], groups: null, access: null })

function PanelOnlyProbe({ wt, obs }: { wt: Worktree; obs: Obs }): null {
  obs.groups = useChecksPanelGroups({
    isPanelVisible: true,
    activeWorktree: wt,
    activeWorktreeId: wt.id
  })
  return null
}

function CombinedProbe({ wt, obs }: { wt: Worktree; obs: Obs }): null {
  const groups = useChecksPanelGroups({
    isPanelVisible: true,
    activeWorktree: wt,
    activeWorktreeId: wt.id
  })
  const { workspace, panel, checksRead, commentsRead, review, eligibility } = groups
  const ghPr = review.activeReview?.provider === 'github' ? review.pr : null
  const details = usePullRequestSidebarDetails(
    workspace.repo,
    ghPr,
    panel.isPanelVisible,
    eligibility.prFetchedAt
  )
  const access = useHostedReviewAccess(
    workspace.repo,
    review.activeReview,
    review.pr?.prRepo,
    panel.isPanelVisible
  )
  obs.groups = groups
  obs.access = access
  const sk0 = Boolean(
    ghPr && review.prNumber && !checksRead.checksLoaded && !checksRead.checksError
  )
  const sk1 = Boolean(
    ghPr && review.prNumber && !commentsRead.commentsLoaded && !commentsRead.commentsError
  )
  const sk2 = Boolean(ghPr && details.loading)
  const sk3 = Boolean(ghPr && access.loading)
  useLayoutEffect(() => {
    obs.sk[0] += Number(sk0)
    obs.sk[1] += Number(sk1)
    obs.sk[2] += Number(sk2)
    obs.sk[3] += Number(sk3)
  }, [sk0, sk1, sk2, sk3, obs])
  return null
}

let container: HTMLDivElement
let root: Root
const initialStoreState = useAppStore.getState()

const renderProbes = (
  entries: [string, Worktree | null, Obs][],
  Comp: typeof CombinedProbe = CombinedProbe
) =>
  act(() =>
    root.render(
      createElement(
        ConfirmationDialogContext.Provider,
        { value: ALWAYS_CONFIRM },
        entries.map(([key, wt, obs]) => (wt ? createElement(Comp, { key, wt, obs }) : null))
      )
    )
  )
const renderProbe = (wt: Worktree | null, obs: Obs) => renderProbes([['s', wt, obs]])
const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))
const revisit = async (wt: Worktree, obs: Obs, leaveMs = 50, settleMs = 10) => {
  renderProbe(null, obs)
  await advance(leaveMs)
  renderProbe(wt, obs)
  await advance(settleMs)
}
const updatePr = (branch: string, pr: PRInfo) =>
  act(() =>
    useAppStore.setState((s) => ({
      prCache: { ...s.prCache, [prKey(branch)]: { data: pr, fetchedAt: Date.now() } }
    }))
  )

function trackEvents() {
  const counts = [0, 0]
  const spies = (
    [
      [window, 'focus', 0],
      [document, 'visibilitychange', 1]
    ] as const
  ).flatMap(([target, name, idx]) => {
    const add = target.addEventListener.bind(target)
    const rem = target.removeEventListener.bind(target)
    return [
      vi.spyOn(target, 'addEventListener').mockImplementation((t, l, o) => {
        counts[idx] += Number(t === name)
        return add(t, l, o)
      }),
      vi.spyOn(target, 'removeEventListener').mockImplementation((t, l, o) => {
        counts[idx] -= Number(t === name)
        return rem(t, l, o)
      })
    ]
  })
  return { counts, restore: () => spies.forEach((s) => s.mockRestore()) }
}

beforeAll(async () => {
  await import('@/store/github/github-async-actions')
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-16T12:00:00Z'))
  workItemDetailsCache.clear()
  hostedReviewPropertiesCache.clear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  useAppStore.setState(initialStoreState, true)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  workItemDetailsCache.clear()
  hostedReviewPropertiesCache.clear()
  useAppStore.setState(initialStoreState, true)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('pull request sidebar properties revisit caching and scale contract', () => {
  it.each([10, 100])(
    'keeps total details+properties reads at 2, 0 extra card/checks/comments reads, and 0 skeletons across %d leave/return cycles inside 15s',
    async (cycles) => {
      const ev = trackEvents()
      try {
        const { c } = setupHarness()
        const wtA = makeWt('wt-a', 'feature-42', 'head-a')
        const wtOther = makeWt('wt-other', 'clean-branch', 'head-other')
        seedStore(
          [wtA, wtOther],
          [
            ['feature-42', makePR(42)],
            ['clean-branch', null]
          ]
        )
        const obs = makeObs()
        renderProbe(wtA, obs)
        await advance(10)
        expect([c.checks, c.comments, c.details, c.props]).toEqual([1, 1, 1, 1])

        const base = { ...c }
        obs.sk = [0, 0, 0, 0]
        for (let i = 0; i < cycles; i += 1) {
          renderProbe(i % 2 === 0 ? null : wtOther, obs)
          await advance(50)
          renderProbe(wtA, obs)
          await advance(50)
        }
        expect([
          c.details + c.props,
          c.card - base.card,
          c.checks - base.checks + (c.comments - base.comments),
          ...obs.sk
        ]).toEqual([2, 0, 0, 0, 0, 0, 0])
        renderProbe(null, obs)
        expect([vi.getTimerCount(), ...ev.counts]).toEqual([0, 0, 0])
      } finally {
        ev.restore()
      }
    }
  )

  it('dedupes overlapping cold mounts, skips unchanged past-15s returns, re-reads once on updatedAt, and caps caches at 50', async () => {
    const { c, holdDetails, releaseDetails, holdProps, releaseProps } = setupHarness()
    const [dDef, pDef] = [holdDetails(), holdProps()]
    const wt = makeWt('wt-overlap', 'feature-42')
    const pr = makePR(42)
    const obs = makeObs()
    seedStore([wt], [['feature-42', pr]])
    renderProbes([
      ['p1', wt, obs],
      ['p2', wt, makeObs()]
    ])
    await advance(10)
    expect([c.details, c.props]).toEqual([1, 1])

    releaseDetails()
    releaseProps()
    await act(async () => {
      dDef.resolve(makeDetails(pr))
      pDef.resolve(PROPS)
      await Promise.resolve()
    })
    obs.sk = [0, 0, 0, 0]
    await revisit(wt, obs, 16_000, 10)
    expect([c.details, c.props, obs.sk[2], obs.sk[3]]).toEqual([1, 1, 0, 0])

    await advance(1_000)
    updatePr('feature-42', makePR(42, { updatedAt: '2026-12-16T12:05:00Z' }))
    await advance(10)
    expect([c.details, c.props, obs.sk[2], obs.sk[3]]).toEqual([2, 2, 0, 0])

    const wts = Array.from({ length: 60 }, (_, i) => makeWt(`wt-${i + 1}`, `branch-${i + 1}`))
    seedStore(
      wts,
      wts.map((_w, i): [string, PRInfo] => [`branch-${i + 1}`, makePR(i + 1)])
    )
    for (let i = 0; i < 50; i += 1) {
      renderProbe(wts[i], obs)
      await advance(5)
    }
    renderProbe(wts[0], obs)
    await advance(5)
    for (let i = 50; i < 60; i += 1) {
      renderProbe(wts[i], obs)
      await advance(5)
    }
    expect([
      workItemDetailsCache.size,
      hostedReviewPropertiesCache.size,
      hostedReviewPropertiesCache.has(ghPropKey(1)),
      hostedReviewPropertiesCache.has(ghPropKey(2))
    ]).toEqual([50, 50, true, false])
  })

  it.each([10, 100])(
    'issues 0 properties reads and 0 listener broadcasts across %d unobserved manual Refreshes',
    async (clicks) => {
      const { c } = setupHarness()
      const wt = makeWt('wt-unobs', 'feature-42')
      seedStore([wt], [['feature-42', makePR(42)]])
      const obs = makeObs()
      const otherListener = vi.fn()
      const unsub = subscribeHostedReviewPropertiesKey(ghPropKey(999), otherListener)
      try {
        renderProbes([['u', wt, obs]], PanelOnlyProbe)
        await advance(10)
        for (let i = 0; i < clicks; i += 1) {
          await act(async () => void (await obs.groups!.manualRefresh.handleRefresh()))
        }
        expect([
          c.props,
          otherListener.mock.calls.length,
          hostedReviewPropertiesCache.size
        ]).toEqual([0, 0, 0])
      } finally {
        unsub()
      }
    }
  )

  it('settles visible manual Refresh immediately while properties stay pending on GitHub and GitLab, warms cache when observed, and keeps raw reads live', async () => {
    const glReview: HostedReviewInfo = {
      provider: 'gitlab',
      number: 77,
      title: 'MR !77',
      state: 'open',
      url: 'https://gitlab.example.com/acme/app/-/merge_requests/77',
      status: 'success',
      updatedAt: '2026-12-16T10:00:00Z',
      mergeable: 'MERGEABLE',
      headSha: 'gl-sha-1',
      gitlabProject: { host: 'gitlab.example.com', path: 'acme/app' }
    }
    const glTarget = {
      provider: 'gitlab' as const,
      number: 77,
      projectRef: { host: 'gitlab.example.com', path: 'acme/app' }
    }
    let hostedReply: HostedReviewInfo | null = null
    const { c, holdProps, releaseProps } = setupHarness({
      hostedReviewForBranch: async () => hostedReply
    })
    const checkRefresh = async (obs: Obs, key: string, labelName: string) => {
      const before = c.props
      const pending = holdProps()
      let settled = false
      let p!: Promise<void>
      act(
        () => void (p = obs.groups!.manualRefresh.handleRefresh().then(() => void (settled = true)))
      )
      await advance(10)
      await p
      expect([
        settled,
        obs.groups?.refreshState.isRefreshing,
        obs.groups?.refreshState.refreshInFlightRef.current,
        c.props - before,
        Boolean(hostedReviewPropertiesCache.get(key)?.pending)
      ]).toEqual([true, false, false, 1, true])
      await act(async () => {
        pending.resolve({ ...PROPS, labels: [{ name: labelName, color: '0e8a16' }] })
        await Promise.resolve()
      })
      expect(hostedReviewPropertiesCache.get(key)?.access).toMatchObject({
        labels: [{ name: labelName, color: '0e8a16' }]
      })
      releaseProps()
    }

    const wt = makeWt('wt-refresh', 'feature-42')
    seedStore([wt], [['feature-42', makePR(42)]])
    const obs = makeObs()
    renderProbe(wt, obs)
    await advance(10)
    await checkRefresh(obs, ghPropKey(42), 'gh-warmed')

    // Raw uncached readHostedReviewProperties stays live inside 30s.
    const rawBefore = c.props
    await readHostedReviewProperties(REPO, glTarget)
    await readHostedReviewProperties(REPO, glTarget)
    expect(c.props - rawBefore).toBe(2)

    hostedReply = glReview
    const wtGl = makeWt('wt-gl', 'feature-gl')
    const hostedKey = getHostedReviewCacheKey(
      REPO.path,
      'feature-gl',
      null,
      REPO.id,
      null,
      REPO.executionHostId,
      true
    )
    useAppStore.setState({
      repos: [REPO],
      worktreesByRepo: { [REPO.id]: [wtGl] },
      prCache: {},
      hostedReviewCache: {
        [hostedKey]: { data: glReview, fetchedAt: Date.now(), providerReadGeneration: 1 }
      }
    })
    renderProbe(wtGl, obs)
    await advance(10)
    const glKey = getHostedReviewPropertiesCacheKey(REPO, glTarget)
    await checkRefresh(obs, glKey, 'gl-warmed')
    renderProbe(null, obs)
    expect(hasHostedReviewPropertiesSubscriber(glKey)).toBe(false)
  })

  it('retries failed properties reads once on revisit without looping, deduping overlapping mounts', async () => {
    let fail = true
    let deferred: PromiseWithResolvers<HostedReviewPropertiesResult> | null = null
    const { c } = setupHarness({
      propertiesDelay: () =>
        deferred
          ? deferred.promise
          : fail
            ? Promise.reject(new Error('err'))
            : Promise.resolve(PROPS)
    })
    const wt = makeWt('wt-fail', 'feature-42')
    seedStore([wt], [['feature-42', makePR(42)]])
    const obs = makeObs()
    renderProbe(wt, obs)
    await advance(1_000)
    expect([c.props, obs.access?.error]).toEqual([1, true])
    for (let i = 0; i < 3; i += 1) {
      await advance(5_000)
      updatePr('feature-42', makePR(42))
      await advance(10)
    }
    expect(c.props).toBe(1)
    renderProbe(null, obs)
    await advance(50)
    deferred = Promise.withResolvers<HostedReviewPropertiesResult>()
    renderProbes([
      ['r1', wt, obs],
      ['r2', wt, obs]
    ])
    await advance(10)
    expect(c.props).toBe(2)
    await act(async () => {
      deferred!.reject(new Error('err'))
      await vi.advanceTimersByTimeAsync(1_000)
    })
    expect([c.props, obs.access?.error]).toEqual([2, true])
    deferred = null
    fail = false
    await revisit(wt, obs)
    expect([c.props, obs.access?.error]).toEqual([3, false])
    await revisit(wt, obs)
    expect(c.props).toBe(3)
  })

  it('bounds reads, skeletons, timers, and listeners across 10 workspaces switched round-robin 100 times inside and past 15s', async () => {
    const W = 10
    const S = 100
    const STALE = S / 2
    const ev = trackEvents()
    try {
      const { c, getActiveMutated } = setupHarness({
        onEnqueuePRRefresh: async ({ candidate }) => {
          if (!candidate?.cacheKey) {
            return
          }
          await Promise.resolve()
          useAppStore.setState((s) => {
            const cur = s.prCache[candidate.cacheKey!]
            return cur
              ? {
                  prCache: {
                    ...s.prCache,
                    [candidate.cacheKey!]: { data: cur.data, fetchedAt: Date.now() }
                  }
                }
              : s
          })
        }
      })
      const wts = Array.from({ length: W }, (_, i) =>
        makeWt(`wt-rr-${i + 1}`, `feature-rr-${i + 1}`, `head-rr-${i + 1}`)
      )
      seedStore(
        wts,
        wts.map((_w, i): [string, PRInfo] => [`feature-rr-${i + 1}`, makePR(101 + i)])
      )
      const obs = makeObs()
      const res = () => [vi.getTimerCount(), ...ev.counts, getActiveMutated()]
      let baseRes = [0, 0, 0, 0]
      for (let i = 0; i < W; i += 1) {
        renderProbe(wts[i], obs)
        await advance(1_000)
        if (i === 0) {
          baseRes = res()
        }
      }
      const cold = [c.checks, c.comments, c.details, c.props]
      obs.sk = [0, 0, 0, 0]
      const inside = [0, 0, 0]
      const past = [0, 0, 0]
      const peak = [...baseRes]
      for (let step = 0; step < S; step += 1) {
        const b0 = { ...c }
        renderProbe(wts[step % W], obs)
        await advance(1_000)
        const b = (Math.floor(step / W) + 1) % 2 === 1 ? inside : past
        b[0] += c.card - b0.card
        b[1] += c.checks - b0.checks
        b[2] += c.comments - b0.comments
        res().forEach((v, i) => (peak[i] = Math.max(peak[i], v)))
      }
      renderProbe(null, obs)
      expect([
        cold,
        obs.sk,
        inside,
        past,
        c.card <= W + STALE && c.checks <= W + STALE && c.comments <= W + STALE,
        c.details,
        c.props,
        workItemDetailsCache.size,
        hostedReviewPropertiesCache.size,
        peak,
        res()
      ]).toEqual([
        [W, W, W, W],
        [0, 0, 0, 0],
        [0, 0, 0],
        [STALE, STALE, STALE],
        true,
        W,
        W,
        W,
        W,
        baseRes,
        [0, 0, 0, 0]
      ])
    } finally {
      ev.restore()
    }
  })
})
