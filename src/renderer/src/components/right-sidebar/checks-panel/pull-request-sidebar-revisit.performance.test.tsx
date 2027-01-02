// @vitest-environment happy-dom

/**
 * Perf contract: warm PR sidebar revisits inside 15s issue 0 extra IPC reads and 0 skeletons across
 * N/10N cycles, hidden panels take 0 commits on matching cache updates, and delayed mutations reconcile.
 */

import { act, useLayoutEffect, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { workItemDetailsCache } from '@/lib/work-items/github/work-item-details-cache'
import { useChecksPanelGroups } from './ChecksPanel'
import type { ChecksPanelGroups } from './panel/panel-groups'
import { refreshGitHubSidebarCaches } from './refresh/hosted-review-manual-refresh'
import { getSidebarWorkItemDetailsCacheKey } from './review-data/use-pull-request-sidebar-details'
import {
  checkReads,
  detailsDriver,
  countCacheNotifies,
  DetailsSidecar,
  CHECK_SAMPLE,
  COMMENT_SAMPLE,
  ELIGIBILITY,
  makeCheck,
  makeComment,
  makeDetails,
  makePR,
  makeWt,
  prKeyFor,
  repoKeyFor,
  REPO,
  PR_REPO,
  startAct,
  STATUS
} from './pull-request-sidebar-details.test-harness'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { useAppStore } from '@/store/index'
import { prChecksCacheSuffix, prCommentsCacheSuffix } from '@/store/github/cache/cache-identity'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { PRComment } from '#shared/github/comments/comment-types'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import type { Worktree } from '#shared/worktree/types'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const ALWAYS_CONFIRM = async () => true
const COUNT_KEYS = ['prForBranch', 'enqueuePRRefresh', 'prChecks', 'prComments'] as const
type Counts = Record<(typeof COUNT_KEYS)[number], number>

function setupIpcHarness(opts?: { checks?: PRCheckDetail[]; comments?: PRComment[] }) {
  const counts: Counts = { prForBranch: 0, enqueuePRRefresh: 0, prChecks: 0, prComments: 0 }
  let heldK: PromiseWithResolvers<PRCheckDetail[]> | null = null
  let heldC: PromiseWithResolvers<PRComment[]> | null = null
  const [ck, cm] = [opts?.checks ?? CHECK_SAMPLE, opts?.comments ?? COMMENT_SAMPLE]
  const ok = async () => ({ ok: true as const })
  let nextPostedId = 300
  const nextPostedComment = (body: string, extra?: Partial<PRComment>): PRComment => {
    nextPostedId += 1
    const seconds = String(nextPostedId - 300).padStart(2, '0')
    return {
      ...makeComment(nextPostedId, 'alex', body),
      createdAt: `2026-12-16T09:01:${seconds}Z`,
      ...extra
    }
  }
  const ghApi = {
    prForBranch: vi.fn(async () => ((counts.prForBranch += 1), makePR(42))),
    enqueuePRRefresh: vi.fn(
      async () => ((counts.enqueuePRRefresh += 1), { kind: 'queued' as const })
    ),
    prChecks: vi.fn(async () => ((counts.prChecks += 1), heldK?.promise ?? ck)),
    prComments: vi.fn(async () => ((counts.prComments += 1), heldC?.promise ?? cm)),
    onWorkItemMutated: vi.fn(() => () => {}),
    addIssueComment: vi.fn(async ({ body }: { body: string }) => ({
      ok: true as const,
      comment: nextPostedComment(body)
    })),
    addPRReviewCommentReply: vi.fn(
      async ({ body, threadId, path, line }: Partial<PRComment> & { body: string }) => ({
        ok: true as const,
        comment: nextPostedComment(body, { threadId, path, line })
      })
    ),
    updateIssueCommentBySlug: vi.fn(ok),
    deleteIssueCommentBySlug: vi.fn(ok)
  }
  const rpc: Record<string, unknown> = {
    'git.status': STATUS,
    'git.upstreamStatus': STATUS.upstreamStatus
  }
  vi.stubGlobal('api', {
    ...window.api,
    gh: { ...window.api?.gh, ...ghApi },
    git: {
      ...window.api?.git,
      status: vi.fn(async () => STATUS),
      getUpstreamStatus: vi.fn(async () => STATUS.upstreamStatus)
    },
    hostedReview: {
      ...window.api?.hostedReview,
      getCreationEligibility: vi.fn(async () => ELIGIBILITY),
      forBranch: vi.fn(async () => null)
    },
    runtime: {
      call: vi.fn(async ({ method }: { method: string }) => ({
        id: '1',
        ok: true,
        result: rpc[method] ?? null
      }))
    }
  })
  return {
    counts,
    ghApi,
    holdChecks: () => (heldK = Promise.withResolvers<PRCheckDetail[]>()),
    releaseChecks: () => (heldK = null),
    holdComments: () => (heldC = Promise.withResolvers<PRComment[]>()),
    releaseComments: () => (heldC = null)
  }
}

const seedPRs = (specs: [string, string, PRInfo, string?, Partial<Worktree>?][]) => {
  const wts = specs.map(([id, br, , head, ov]) => makeWt(id, br, head, ov))
  useAppStore.setState({
    repos: [REPO],
    worktreesByRepo: { [REPO.id]: wts },
    prCache: Object.fromEntries(
      specs.map(([, b, d]) => [prKeyFor(b), { data: d, fetchedAt: Date.now() }])
    ),
    checksCache: {},
    commentsCache: {},
    hostedReviewCache: {},
    prRefreshStates: {}
  })
  return wts
}
const seedOne = (id: string, prOv?: Partial<PRInfo>, wtOv?: Partial<Worktree>) =>
  seedPRs([[id, 'feature-42', makePR(42, prOv), 'head-1', wtOv]])[0]
const ZERO_OBS = { checksSkel: 0, commentsSkel: 0, commits: 0, commentCommits: 0, sk: 0 }
type Obs = typeof ZERO_OBS & {
  withDetails: boolean
  groups: ChecksPanelGroups | null
  details: GitHubWorkItemDetails | null
}
const makeObs = (withDetails = false): Obs => ({
  ...ZERO_OBS,
  groups: null,
  details: null,
  withDetails
})
const resetObs = (o: Obs) => Object.assign(o, ZERO_OBS)
const skels = (o: Obs) => [o.checksSkel, o.commentsSkel]

function PanelProbe(p: { wt: Worktree; obs: Obs; visible?: boolean }): ReactElement | null {
  const visible = p.visible ?? true
  const groups = useChecksPanelGroups({
    isPanelVisible: visible,
    activeWorktree: p.wt,
    activeWorktreeId: p.wt.id
  })
  p.obs.groups = groups
  const { workspace: ws, checksRead: cr, commentsRead: cm, review: rv, activeRead: ar } = groups
  const show = Boolean(
    visible &&
    ws.activeWorktree &&
    !rv.isFolder &&
    rv.activeReview &&
    ws.repo &&
    (rv.prNumber || rv.activeGitLabReview) &&
    ar.stateRequestKey
  )
  const coldChecks = show && !cr.checksLoaded && !cr.gitLabPipelineCheck && !cr.checksError
  const coldComments = show && !cm.commentsLoaded && !cm.commentsError
  useLayoutEffect(() => void (p.obs.commits += 1))
  useLayoutEffect(() => void (p.obs.commentCommits += 1), [cm.comments, p.obs])
  useLayoutEffect(
    () =>
      void ((p.obs.checksSkel += Number(coldChecks)), (p.obs.commentsSkel += Number(coldComments))),
    [coldChecks, coldComments, p.obs]
  )
  return p.obs.withDetails ? <DetailsSidecar g={groups} obs={p.obs} /> : null
}

let container: HTMLDivElement
let root: Root
const initialStore = useAppStore.getState()
const renderProbes = (entries: [string, Worktree | null, boolean?][], obs: Obs) =>
  act(() =>
    root.render(
      <ConfirmationDialogContext.Provider value={ALWAYS_CONFIRM}>
        {entries.map(([k, wt, vis]) =>
          wt ? <PanelProbe key={k} wt={wt} obs={obs} visible={vis} /> : null
        )}
      </ConfirmationDialogContext.Provider>
    )
  )
const renderProbe = (wt: Worktree | null, obs: Obs, vis = true) =>
  renderProbes([['single', wt, vis]], obs)
const tick = (ms = 10) => act(async () => vi.advanceTimersByTimeAsync(ms))
const showProbe = async (wt: Worktree | null, obs: Obs, vis = true) => (
  renderProbe(wt, obs, vis),
  await tick()
)
const mountWarm = async (wt: Worktree) => {
  const obs = makeObs()
  await showProbe(wt, obs)
  return obs
}
const leaveAndReturn = async (wt: Worktree, obs: Obs, ms = 50, flush = false) => {
  renderProbe(null, obs)
  await tick(ms)
  renderProbe(wt, obs)
  if (flush) {
    await tick()
  }
}
const checkNames = (o: Obs) => o.groups?.checksRead.checks.map((c) => c.name)
const commentBodies = (o: Obs) => o.groups?.commentsRead.comments.map((c) => c.body)
const commentIds = (o: Obs) => o.groups?.commentsRead.comments.map((c) => c.id)
const loadingFlags = (o: Obs) => [
  o.groups?.checksRead.checksLoading,
  o.groups?.commentsRead.commentsLoading
]
const editC = (o: Obs, body: string) =>
  o.groups!.commentActions.handleEditComment(COMMENT_SAMPLE[0], body)
const delC = (o: Obs) => o.groups!.commentActions.handleDeleteComment(COMMENT_SAMPLE[1])
const expectDelta = (c: Counts, b: Counts, exp: number[]) =>
  expect(COUNT_KEYS.map((k) => c[k] - b[k])).toEqual(exp)
const expectZero = (c: Counts, b: Counts) => expectDelta(c, b, [0, 0, 0, 0])

beforeAll(() => import('@/store/github/github-async-actions').then(() => undefined))
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-16T12:00:00Z'))
  workItemDetailsCache.clear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  useAppStore.setState(initialStore, true)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  workItemDetailsCache.clear()
  useAppStore.setState(initialStore, true)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('pull request sidebar revisit panel policy', () => {
  it.each([10, 100])(
    'issues 0 extra PR card, checks, or comments reads and 0 skeletons across %d leave/return cycles inside 15s',
    async (cycles) => {
      const { counts } = setupIpcHarness()
      const [wtA, wtB] = seedPRs([
        ['wt-a', 'feature-42', makePR(42), 'head-a'],
        ['wt-b', 'feature-99', makePR(99), 'head-b']
      ])
      const obs = await mountWarm(wtA)
      await showProbe(wtB, obs)
      expect([counts.prChecks, counts.prComments]).toEqual([2, 2])
      const baseline = { ...counts }
      resetObs(obs)
      for (let i = 0; i < cycles; i += 1) {
        renderProbe(i % 2 === 0 ? null : wtB, obs)
        await tick(50)
        renderProbe(wtA, obs)
        await tick(50)
      }
      expectZero(counts, baseline)
      expect(skels(obs)).toEqual([0, 0])
      renderProbe(null, obs)
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  it.each([10, 100])(
    'avoids hidden-panel commits across %d matching comments and checks publications and reconciles on warm resume',
    async (updates) => {
      const { counts } = setupIpcHarness()
      const wt = seedOne('wt-hidden')
      const obs = await mountWarm(wt)
      await showProbe(wt, obs, false)
      const baseline = { ...counts }
      resetObs(obs)
      const cKey = repoKeyFor(prCommentsCacheSuffix(42, PR_REPO))
      const kKey = repoKeyFor(prChecksCacheSuffix(42, PR_REPO, 'sha-42-v1'))
      for (let i = 1; i <= updates; i += 1) {
        const fetchedAt = Date.now() + i
        const nextC = { data: [makeComment(101, 'alex', `Updated ${i}`)], fetchedAt }
        const nextK = { data: [makeCheck(`check-${i}`, i)], fetchedAt, headSha: 'sha-42-v1' }
        act(() =>
          useAppStore.setState((s) => ({
            commentsCache: { ...s.commentsCache, [cKey]: nextC },
            checksCache: { ...s.checksCache, [kKey]: nextK }
          }))
        )
      }
      expect([obs.commits, obs.commentCommits]).toEqual([0, 0])
      await showProbe(wt, obs, true)
      expectZero(counts, baseline)
      expect([skels(obs), commentBodies(obs), checkNames(obs)]).toEqual([
        [0, 0],
        [`Updated ${updates}`],
        [`check-${updates}`]
      ])
    }
  )

  it('dedupes N overlapping mounts during a cold load to one read per source', async () => {
    const { counts, holdChecks, holdComments } = setupIpcHarness()
    const [checksDef, commentsDef] = [holdChecks(), holdComments()]
    const wt = seedOne('wt-overlap')
    renderProbes(
      Array.from({ length: 10 }, (_, n): [string, Worktree] => [`o-${n}`, wt]),
      makeObs()
    )
    await tick()
    expect([counts.prChecks, counts.prComments]).toEqual([1, 1])
    await act(async () => (checksDef.resolve(CHECK_SAMPLE), commentsDef.resolve(COMMENT_SAMPLE)))
    expect([counts.prChecks, counts.prComments]).toEqual([1, 1])
  })

  it('skips forced conflict PR reads inside 15s and refreshes once past 15s', async () => {
    const { counts } = setupIpcHarness()
    const wt = seedOne('wt-conflict', { mergeable: 'CONFLICTING' })
    const obs = await mountWarm(wt)
    expect(counts.prForBranch).toBe(0)
    const baseEnqueues = counts.enqueuePRRefresh
    for (let i = 0; i < 10; i += 1) {
      await leaveAndReturn(wt, obs, 100)
      await tick(100)
    }
    expect([counts.prForBranch, counts.enqueuePRRefresh - baseEnqueues]).toEqual([0, 0])
    await leaveAndReturn(wt, obs, 16_000, true)
    expect(counts.prForBranch).toBe(1)
  })

  it('honors 15s revisit grace for empty checks at 11s, refreshes (+3) past 15s with loading flags on and skeletons off, and clears commentsLoading across head pushes', async () => {
    const { counts, holdChecks, releaseChecks, holdComments } = setupIpcHarness({
      checks: [],
      comments: []
    })
    const wt = seedOne('wt-empty')
    const obs = await mountWarm(wt)
    const baseline = { ...counts }
    resetObs(obs)
    await leaveAndReturn(wt, obs, 11_000, true)
    expectZero(counts, baseline)
    expect(skels(obs)).toEqual([0, 0])
    const pendingChecks = holdChecks()
    let pendingComments = holdComments()
    await leaveAndReturn(wt, obs, 5_000, true)
    const disabled = obs.groups?.aiActions.resolveCommentsWithAIDisabledReason
    expect([...loadingFlags(obs), disabled, ...skels(obs)]).toEqual([
      true,
      true,
      'Comments are still loading.',
      0,
      0
    ])
    await act(async () => (pendingChecks.resolve([]), pendingComments.resolve([])))
    expect([...loadingFlags(obs), ...skels(obs)]).toEqual([false, false, 0, 0])
    expectDelta(counts, baseline, [0, 1, 1, 1])
    const prKey = prKeyFor('feature-42')
    releaseChecks()
    for (const [sha, trigger] of [
      ['sha-42-v2', () => obs.groups!.reviewData.fetchComments({ force: true })],
      ['sha-42-v3', () => obs.groups!.manualRefresh.handleRefresh()]
    ] as const) {
      pendingComments = holdComments()
      const read = startAct(trigger)
      await tick()
      expect(obs.groups?.commentsRead.commentsLoading).toBe(true)
      const nextPR = { data: makePR(42, { headSha: sha }), fetchedAt: Date.now() }
      act(() => useAppStore.setState((s) => ({ prCache: { ...s.prCache, [prKey]: nextPR } })))
      await tick()
      await act(async () => (pendingComments.resolve([]), await read))
      expect(obs.groups?.commentsRead.commentsLoading).toBe(false)
    }
  })

  it('reuses checks when a mounted tab returns after the cooldown but inside 15s', async () => {
    const { counts } = setupIpcHarness()
    const wt = seedOne('wt-kept')
    const obs = await mountWarm(wt)
    const baseline = { ...counts }
    await showProbe(wt, obs, false)
    await tick(11_000)
    await showProbe(wt, obs)
    expectZero(counts, baseline)
    expect(checkNames(obs)).toEqual(['unit-tests'])
  })

  it('keeps a saved edit when the entry read is waiting for manual refresh', async () => {
    const { holdComments, counts } = setupIpcHarness()
    const wt = seedOne('wt-overlap')
    const obs = await mountWarm(wt)
    const entry = holdComments()
    await leaveAndReturn(wt, obs, 16_000, true)
    const manual = holdComments()
    const refresh = startAct(() => obs.groups!.manualRefresh.handleRefresh())
    await tick()
    expect(counts.prComments).toBe(3)
    await act(async () => entry.resolve(COMMENT_SAMPLE))
    await act(() => editC(obs, 'saved'))
    await act(async () => (manual.resolve(COMMENT_SAMPLE), await refresh))
    await tick()
    expect(commentBodies(obs)).toEqual(['saved', 'Second comment body'])
  })

  it('joins an in-flight manual refresh across remount inside 15s and updates mounted checks and comments without a 3rd IPC', async () => {
    const { counts, holdChecks, holdComments } = setupIpcHarness()
    const wt = seedOne('wt-manual-remount')
    const obs = await mountWarm(wt)
    expect([checkNames(obs), counts.prChecks, counts.prComments]).toEqual([['unit-tests'], 1, 1])
    const [pendingChecks, pendingComments] = [holdChecks(), holdComments()]
    const manualRefresh = startAct(() => obs.groups!.manualRefresh.handleRefresh())
    await tick()
    expect([counts.prChecks, counts.prComments]).toEqual([2, 2])
    resetObs(obs)
    await leaveAndReturn(wt, obs, 50, true)
    expect([counts.prChecks, counts.prComments, ...skels(obs)]).toEqual([2, 2, 0, 0])
    await act(async () => {
      pendingChecks.resolve([makeCheck('current', 99)])
      pendingComments.resolve([makeComment(201, 'alex', 'Refreshed comment body')])
      await manualRefresh
    })
    await tick()
    expect([counts.prChecks, counts.prComments, ...loadingFlags(obs)]).toEqual([2, 2, false, false])
    expect([checkNames(obs), commentBodies(obs)]).toEqual([['current'], ['Refreshed comment body']])
  })

  it('gates GitHub entry, wake, comment, and conflict reads when returning with a non-GitHub linked review', async () => {
    const { counts } = setupIpcHarness()
    const obs = await mountWarm(seedOne('wt-provider', { mergeable: 'CONFLICTING' }))
    expect([counts.prChecks, counts.prComments]).toEqual([1, 1])
    const baseline = { ...counts }
    const wtBb = makeWt('wt-provider', 'feature-42', 'head-1', { linkedBitbucketPR: 77 })
    act(() => useAppStore.setState({ worktreesByRepo: { [REPO.id]: [wtBb] } }))
    await leaveAndReturn(wtBb, obs, 16_000, true)
    expectZero(counts, baseline)
  })

  it('updates mounted comments when a delayed edit or delete settles after remount with 1 total comments read', async () => {
    const { counts, ghApi } = setupIpcHarness()
    const wt = seedOne('wt-delayed-mut')
    const obs = await mountWarm(wt)
    const runDelayed = async (
      mock: typeof ghApi.updateIssueCommentBySlug,
      mutate: () => Promise<unknown>
    ) => {
      const pending = Promise.withResolvers<{ ok: true }>()
      mock.mockImplementationOnce(() => pending.promise)
      const done = startAct(mutate)
      await leaveAndReturn(wt, obs, 50, true)
      await act(async () => (pending.resolve({ ok: true }), await done))
    }
    await runDelayed(ghApi.updateIssueCommentBySlug, () => editC(obs, 'after'))
    expect([counts.prComments, commentBodies(obs)]).toEqual([1, ['after', 'Second comment body']])
    await runDelayed(ghApi.deleteIssueCommentBySlug, () => delC(obs))
    expect([counts.prComments, commentIds(obs)]).toEqual([1, [101]])
  })

  it('fences comment edits and deletes against an in-flight comments read so stale data never reverts on return', async () => {
    const { holdComments, releaseComments } = setupIpcHarness()
    const wt = seedOne('wt-race')
    const obs = await mountWarm(wt)
    const runRace = async (mutate: () => Promise<unknown>, check: () => void) => {
      const inflight = holdComments()
      const read = startAct(() =>
        obs.groups!.reviewData.fetchComments({ force: true, userRefresh: true })
      )
      await act(async () => void (await mutate()))
      await act(async () => (inflight.resolve(COMMENT_SAMPLE), await read))
      check()
      releaseComments()
      await leaveAndReturn(wt, obs)
      check()
    }
    await runRace(
      () => editC(obs, 'Edited while read in flight'),
      () =>
        expect(commentBodies(obs)).toEqual(['Edited while read in flight', 'Second comment body'])
    )
    await runRace(
      () => delC(obs),
      () => expect(commentIds(obs)).toEqual([101])
    )
    await tick()
  })

  it('restores an evicted list with its saved deletion when the pending read lands', async () => {
    const { counts, holdComments } = setupIpcHarness()
    const wt = seedOne('wt-evict')
    const obs = await mountWarm(wt)
    const pending = holdComments()
    const read = startAct(() => obs.groups!.reviewData.fetchComments({ force: true }))
    await tick()
    act(() => useAppStore.setState({ commentsCache: {} }))
    await act(() => delC(obs))
    await act(async () => (pending.resolve(COMMENT_SAMPLE), await read))
    await leaveAndReturn(wt, obs, 50, true)
    expect([commentIds(obs), counts.prComments]).toEqual([[101], 2])
  })

  it('accepts a saved edit after its repository is removed', async () => {
    const { ghApi } = setupIpcHarness()
    const obs = await mountWarm(seedOne('wt-removed'))
    const pending = Promise.withResolvers<{ ok: true }>()
    ghApi.updateIssueCommentBySlug.mockImplementationOnce(() => pending.promise)
    const edit = startAct(() => editC(obs, 'saved'))
    await tick()
    renderProbe(null, obs)
    useAppStore.setState({ repos: [] })
    pending.resolve({ ok: true })
    await expect(edit).resolves.toBe(true)
  })

  it('orders edits to the same comment from two worktrees', async () => {
    const { ghApi } = setupIpcHarness()
    const [a, b] = seedPRs([
      ['a', 'one', makePR(42)],
      ['b', 'two', makePR(42)]
    ])
    const obs = await mountWarm(a)
    const pending = Promise.withResolvers<{ ok: true }>()
    ghApi.updateIssueCommentBySlug.mockImplementationOnce(() => pending.promise)
    const first = startAct(() => editC(obs, 'first'))
    await showProbe(b, obs)
    const second = startAct(() => editC(obs, 'second'))
    await tick()
    await act(async () => {
      pending.resolve({ ok: true })
      await Promise.all([first, second])
    })
    await showProbe(a, obs)
    expect(commentBodies(obs)).toEqual(['second', 'Second comment body'])
  })

  it('keeps loading after a head push until the newer comments read finishes', async () => {
    const { holdComments } = setupIpcHarness()
    const obs = await mountWarm(seedOne('wt-loading'))
    const manual = holdComments()
    const refresh = startAct(() => obs.groups!.manualRefresh.handleRefresh())
    await tick()
    const next = { data: makePR(42, { headSha: 'next' }), fetchedAt: Date.now() }
    act(() => useAppStore.setState({ prCache: { [prKeyFor('feature-42')]: next } }))
    await tick()
    const pending = holdComments()
    const read = startAct(() => obs.groups!.reviewData.fetchComments({ userRefresh: true }))
    await tick()
    await act(async () => (manual.reject(new Error('failed read')), await refresh))
    expect(obs.groups?.commentsRead.commentsLoading).toBe(true)
    await act(async () => (pending.resolve(COMMENT_SAMPLE), await read))
    expect(obs.groups?.commentsRead.commentsLoading).toBe(false)
  })

  it('does not serve a legacy checksCache entry whose headSha does not match the current PR head', async () => {
    const { counts } = setupIpcHarness({ checks: [makeCheck('new-head-check', 2)] })
    const wt = seedOne('wt-legacy', { headSha: 'sha-42-v2' })
    const legacyKey = repoKeyFor(prChecksCacheSuffix(42, PR_REPO))
    const legacy = { data: CHECK_SAMPLE, fetchedAt: Date.now(), headSha: 'sha-42-v1' }
    useAppStore.setState({ checksCache: { [legacyKey]: legacy } })
    const obs = makeObs()
    renderProbe(wt, obs)
    const cr = obs.groups?.checksRead
    expect([cr?.checks, cr?.checksLoaded]).toEqual([[], false])
    await tick()
    expect([counts.prChecks, checkNames(obs)]).toEqual([1, ['new-head-check']])
  })

  it.each([10, 100])(
    'persists %d comment edits and a delete into commentsCache with 0 extra comments reads on return',
    async (edits) => {
      const { counts, ghApi } = setupIpcHarness()
      const wt = seedOne('wt-mut')
      const obs = await mountWarm(wt)
      expect(counts.prComments).toBe(1)
      for (let i = 1; i <= edits; i += 1) {
        await act(() => editC(obs, `Edit ${i}`))
      }
      await leaveAndReturn(wt, obs)
      expect(commentBodies(obs)).toEqual([`Edit ${edits}`, 'Second comment body'])
      await act(() => delC(obs))
      await leaveAndReturn(wt, obs)
      expect(commentIds(obs)).toEqual([101])
      await tick()
      const editCalls = ghApi.updateIssueCommentBySlug.mock.calls.length
      expect([editCalls, counts.prComments]).toEqual([edits, 1])
    }
  )

  it('keeps posted comments when cache is empty and a reload fails', async () => {
    const threadComment: PRComment = {
      ...COMMENT_SAMPLE[1],
      threadId: 'thread-1',
      path: 'src/app.ts',
      line: 12
    }
    const { ghApi } = setupIpcHarness({ comments: [COMMENT_SAMPLE[0], threadComment] })
    const obs = await mountWarm(seedOne('wt-post-after-clear'))
    expect(commentIds(obs)).toEqual([101, 102])

    act(() => useAppStore.setState({ commentsCache: {} }))
    expect(useAppStore.getState().commentsCache).toEqual({})

    await act(() => obs.groups!.commentActions.handleAddPRComment('Follow-up'))
    await tick()
    expect(commentIds(obs)).toEqual([101, 102, 301])
    expect(useAppStore.getState().commentsCache).toEqual({})

    await act(() => obs.groups!.commentActions.handleReplyToComment(threadComment, 'Reply'))
    await tick()
    expect(commentIds(obs)).toEqual([101, 102, 301, 302])
    expect(useAppStore.getState().commentsCache).toEqual({})

    ghApi.prComments.mockRejectedValueOnce(new Error('GitHub API unavailable'))
    await act(() => obs.groups!.manualRefresh.handleRefresh())
    await tick()
    expect([commentIds(obs), obs.groups?.commentsRead.commentsUnavailable]).toEqual([
      [101, 102, 301, 302],
      true
    ])
    expect(useAppStore.getState().commentsCache).toEqual({})

    ghApi.prComments.mockResolvedValueOnce([
      COMMENT_SAMPLE[0],
      threadComment,
      makeComment(301, 'alex', 'Follow-up'),
      { ...makeComment(302, 'alex', 'Reply'), threadId: 'thread-1', path: 'src/app.ts', line: 12 }
    ])
    await act(() => obs.groups!.reviewData.fetchComments({ force: true }))
    await tick()
    const cKey = repoKeyFor(prCommentsCacheSuffix(42, PR_REPO))
    expect([commentIds(obs), obs.groups?.commentsRead.commentsUnavailable]).toEqual([
      [101, 102, 301, 302],
      false
    ])
    expect(useAppStore.getState().commentsCache[cKey]?.data?.map((c) => c.id)).toEqual([
      101, 102, 301, 302
    ])
  })

  it('merges comments posted after cache eviction into an in-flight comments read', async () => {
    const threadComment: PRComment = {
      ...COMMENT_SAMPLE[1],
      threadId: 'thread-1',
      path: 'src/app.ts',
      line: 12
    }
    const initialComments = [COMMENT_SAMPLE[0], threadComment]
    const { holdComments } = setupIpcHarness({ comments: initialComments })
    const obs = await mountWarm(seedOne('wt-post-inflight'))

    const pending = holdComments()
    const read = startAct(() => obs.groups!.reviewData.fetchComments({ force: true }))
    await tick()
    act(() => useAppStore.setState({ commentsCache: {} }))

    await act(() => obs.groups!.commentActions.handleAddPRComment('During read'))
    await act(() => obs.groups!.commentActions.handleReplyToComment(threadComment, 'Reply'))
    expect(useAppStore.getState().commentsCache).toEqual({})

    await act(async () => (pending.resolve(initialComments), await read))
    await tick()
    const cKey = repoKeyFor(prCommentsCacheSuffix(42, PR_REPO))
    const cached = useAppStore.getState().commentsCache[cKey]
    expect(commentIds(obs)).toEqual([101, 102, 301, 302])
    expect(cached?.data?.map((c) => c.id)).toEqual([101, 102, 301, 302])
  })

  it('updates loaded empty and populated commentsCache without extending fetchedAt', async () => {
    const { counts } = setupIpcHarness({ comments: [] })
    const wt = seedOne('wt-post-cached')
    const obs = await mountWarm(wt)
    const cKey = repoKeyFor(prCommentsCacheSuffix(42, PR_REPO))
    const initialEntry = useAppStore.getState().commentsCache[cKey]
    expect(initialEntry?.data).toEqual([])
    const initialFetchedAt = initialEntry?.fetchedAt

    const baseline = { ...counts }
    await tick(5_000)
    await act(() => obs.groups!.commentActions.handleAddPRComment('First comment'))
    const afterPost = useAppStore.getState().commentsCache[cKey]
    expect(afterPost?.fetchedAt).toBe(initialFetchedAt)
    expect(afterPost?.data?.map((c) => [c.id, c.body])).toEqual([[301, 'First comment']])

    const threadComment: PRComment = {
      ...makeComment(301, 'alex', 'First comment'),
      threadId: 'thread-1',
      path: 'src/app.ts',
      line: 4
    }
    await act(() => obs.groups!.commentActions.handleReplyToComment(threadComment, 'First reply'))
    const afterReply = useAppStore.getState().commentsCache[cKey]
    expect(afterReply?.fetchedAt).toBe(initialFetchedAt)
    expect(afterReply?.data?.map((c) => [c.id, c.body, c.threadId])).toEqual([
      [301, 'First comment', undefined],
      [302, 'First reply', 'thread-1']
    ])

    await leaveAndReturn(wt, obs, 50, true)
    expectZero(counts, baseline)
    expect(commentIds(obs)).toEqual([301, 302])
  })

  it('marks commentsCache stale on refreshAllGitHub and keeps comments on failure', async () => {
    const { ghApi } = setupIpcHarness({ comments: COMMENT_SAMPLE })
    const [wtA, wtB] = seedPRs([
      ['wt-stale-a', 'feature-42', makePR(42), 'head-a'],
      ['wt-stale-b', 'feature-99', makePR(99), 'head-b']
    ])
    const obs = await mountWarm(wtA)
    const cKey = repoKeyFor(prCommentsCacheSuffix(42, PR_REPO))
    await act(() => obs.groups!.commentActions.handleAddPRComment('Before reveal'))

    act(() => useAppStore.getState().refreshAllGitHub())
    const staleCache = useAppStore.getState().commentsCache
    expect(staleCache[cKey]?.fetchedAt).toBe(0)
    expect(staleCache[cKey]?.data?.map((c) => c.id)).toEqual([101, 102, 301])

    act(() => useAppStore.getState().refreshAllGitHub())
    expect(useAppStore.getState().commentsCache).toBe(staleCache)

    await act(() => obs.groups!.commentActions.handleAddPRComment('After reveal'))
    const afterPost = useAppStore.getState().commentsCache[cKey]
    expect(afterPost?.fetchedAt).toBe(0)
    expect(afterPost?.data?.map((c) => c.id)).toEqual([101, 102, 301, 302])

    const readsBeforeReopen = ghApi.prComments.mock.calls.length
    ghApi.prComments.mockRejectedValueOnce(new Error('timeout'))
    await leaveAndReturn(wtA, obs, 50, true)
    expect(ghApi.prComments.mock.calls.length).toBe(readsBeforeReopen + 1)
    expect(commentIds(obs)).toEqual([101, 102, 301, 302])
    expect(useAppStore.getState().commentsCache[cKey]?.fetchedAt).toBe(0)

    ghApi.prComments.mockRejectedValueOnce(new Error('timeout'))
    await showProbe(wtB, obs)
    expect([commentIds(obs), obs.groups?.commentsRead.commentsUnavailable]).toEqual([[], true])
  })
})
describe('pull request sidebar details revisit scale contract', () => {
  const budget = (rpc: number, run: Parameters<typeof checkReads>[1]) => () =>
    checkReads(rpc, (size, reads) => {
      act(() => root.render(null))
      workItemDetailsCache.clear()
      useAppStore.setState(initialStore, true)
      return run(size, reads)
    })
  it(
    'skips details reads and broadcasts on unobserved manual Refresh',
    budget(0, async (clicks) => {
      const { counts } = setupIpcHarness()
      detailsDriver()
      const obs = await mountWarm(seedOne('wt-refresh-unobserved'))
      const key = getSidebarWorkItemDetailsCacheKey(REPO, makePR(42))
      const heldPrior = new Promise<GitHubWorkItemDetails | null>(() => {})
      workItemDetailsCache.set(key, { details: null, fetchedAt: 0, pending: heldPrior })
      const notifies = await countCacheNotifies(async () => {
        for (let i = 0; i < clicks; i += 1) {
          await act(() => obs.groups!.manualRefresh.handleRefresh())
        }
        await refreshGitHubSidebarCaches(REPO, makePR(42))
      })
      const entry = workItemDetailsCache.get(key)
      expect([notifies, entry?.pending]).toEqual([0, heldPrior])
      expect([counts.prChecks, counts.prComments]).toEqual([1 + clicks, 1 + clicks])
    })
  )
  it(
    'refreshes observed details without blocking, recovers and stops after unmount',
    budget(4, async (size, reads) => {
      setupIpcHarness()
      const { read, wakes, hold } = detailsDriver()
      const wt = seedOne('wt-refresh-observed')
      const obs = makeObs(true)
      const runRefresh = () =>
        act(async () => {
          await obs.groups!.manualRefresh.handleRefresh()
          await vi.advanceTimersByTimeAsync(10)
        })
      renderProbe(wt, obs)
      await tick()
      expect([reads(), obs.details?.body]).toEqual([1, 'PR description body'])
      const pending = hold()
      let settled = false
      const refreshP = startAct(() =>
        obs.groups!.manualRefresh.handleRefresh().then(() => void (settled = true))
      )
      await tick()
      await act(async () => void (await refreshP))
      const rs = obs.groups!.refreshState
      expect(settled).toBe(true)
      expect([rs.isRefreshing, rs.refreshInFlightRef.current]).toEqual([false, false])
      expect([reads(), wakes().at(-1)]).toEqual([2, true])
      await act(async () => {
        pending.resolve(makeDetails(makePR(42), 'warmed after refresh'))
        await Promise.resolve()
      })
      expect(obs.details?.body).toBe('warmed after refresh')
      read.mockRejectedValueOnce(new Error('temporary details error'))
      await runRefresh()
      expect(obs.groups!.refreshState.isRefreshing).toBe(false)
      expect(obs.details?.body).toBe('warmed after refresh')
      read.mockResolvedValueOnce(makeDetails(makePR(42), 'recovered after failure'))
      await runRefresh()
      expect(obs.details?.body).toBe('recovered after failure')
      renderProbe(null, obs)
      const panelObs = await mountWarm(wt)
      const notifies = await countCacheNotifies(async () => {
        for (let i = 0; i < size; i++) {
          await act(() => panelObs.groups!.manualRefresh.handleRefresh())
        }
      })
      expect(notifies).toBe(0)
    })
  )

  it(
    'keeps one details read and zero skeletons on warm revisits',
    budget(1, async (cycles, reads) => {
      const spies = ([window, document] as const).flatMap((t) => [
        vi.spyOn(t, 'addEventListener'),
        vi.spyOn(t, 'removeEventListener')
      ])
      setupIpcHarness()
      const { wakes } = detailsDriver()
      const [wtA] = seedPRs([['wt-a', 'feature-42', makePR(42), 'head-a']])
      const wtOther = makeWt('wt-other', 'clean-branch', 'head-other')
      useAppStore.setState((s) => ({
        worktreesByRepo: { [REPO.id]: [wtA, wtOther] },
        prCache: { ...s.prCache, [prKeyFor('clean-branch')]: { data: null, fetchedAt: Date.now() } }
      }))
      const obs = makeObs(true)
      renderProbe(wtA, obs)
      await tick()
      expect([reads(), wakes()]).toEqual([1, [undefined]])
      obs.sk = 0
      for (let i = 0; i < cycles; i += 1) {
        renderProbe(i % 2 === 0 ? null : wtOther, obs)
        await tick(50)
        renderProbe(wtA, obs)
        await tick(50)
      }
      renderProbe(null, obs)
      expect([reads(), obs.sk, vi.getTimerCount()]).toEqual([1, 0, 0])
      const winAdds = spies[0].mock.calls.filter(
        ([evt]) => evt !== 'orca:github-work-item-details-cache-mutated'
      ).length
      expect(spies[1].mock.calls.length).toBeGreaterThanOrEqual(winAdds)
      expect(spies[3].mock.calls.length).toBeGreaterThanOrEqual(spies[2].mock.calls.length)
      spies.forEach((s) => s.mockRestore())
    })
  )

  it(
    'dedupes cold mounts, revalidates once on updatedAt and caps the cache at 50',
    budget(61, async (size, reads) => {
      setupIpcHarness()
      const { hold } = detailsDriver()
      const deferred = hold()
      const wt = seedOne('wt-details-overlap')
      const obs = makeObs(true)
      renderProbes(
        Array.from({ length: size }, (_, idx): [string, Worktree] => [`d-${idx}`, wt]),
        obs
      )
      await tick()
      expect(reads()).toBe(1)
      await act(async () => (deferred.resolve(makeDetails(makePR(42))), await Promise.resolve()))
      renderProbe(null, obs)
      obs.sk = 0
      await tick(16_000)
      renderProbe(wt, obs)
      await tick()
      expect([reads(), obs.sk]).toEqual([1, 0])
      await tick(1_000)
      const updated = {
        data: makePR(42, { updatedAt: '2026-12-16T10:05:00Z' }),
        fetchedAt: Date.now()
      }
      act(() =>
        useAppStore.setState((s) => ({
          prCache: { ...s.prCache, [prKeyFor('feature-42')]: updated }
        }))
      )
      await tick()
      expect([reads(), obs.sk]).toEqual([2, 0])
      const specs: [string, string, PRInfo][] = Array.from({ length: 60 }, (_, i) => [
        `wt-cap-${i + 1}`,
        `branch-${i + 1}`,
        makePR(i + 1)
      ])
      for (const w of seedPRs(specs)) {
        renderProbe(w, obs)
        await tick(5)
      }
      expect(workItemDetailsCache.size).toBe(50)
    })
  )
})
