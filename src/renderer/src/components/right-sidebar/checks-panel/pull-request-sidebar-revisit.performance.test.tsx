// @vitest-environment happy-dom

/**
 * Perf contract guarding pull request sidebar revisit reads and skeleton churn.
 * scale=src/renderer/src/components/right-sidebar/checks-panel/pull-request-sidebar-revisit.performance.test.tsx@10:2,100:2
 *
 * Returning to a cached PR inside the 15s grace window must keep total details + properties
 * reads at 2 (1 cold details + 1 cold properties) across 10 and 100 leave/return cycles,
 * issue 0 extra PR card / checks / comments reads after the cold load, and commit 0 skeletons.
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useInlineReviewers } from './review-data/use-inline-reviewers'
import { workItemDetailsCache } from '@/components/github-item-dialog/load-item-details/work-item-details-cache'
import { hostedReviewPropertiesCache } from '@/runtime/source-control/reviews/hosted-review-properties-client'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useAppStore } from '@/store/index'
import { prChecksCacheSuffix } from '@/store/github/cache/cache-identity'
import {
  getGitHubPRCacheKey,
  getGitHubRepoCacheKey
} from '../../../../../shared/github/cache/github-cache-key'
import type { PRCheckDetail } from '../../../../../shared/github/checks/check-types'
import type { PRComment } from '../../../../../shared/github/comments/comment-types'
import type { GitHubWorkItemDetails } from '../../../../../shared/github/work-items/work-item-types'
import type { HostedReviewPropertiesResult } from '../../../../../shared/rpc-contract/source-control/hosted-review-params'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  ALWAYS_CONFIRM,
  CHECK_SAMPLE,
  COMMENT_SAMPLE,
  makeDetails,
  makeObservation,
  makePR,
  makeWorktree,
  PanelProbe,
  PR_REPO,
  PROPERTIES_SAMPLE,
  REPO,
  seedStoreForPRs,
  setupIpcHarness,
  type Observation
} from './__tests__/revisit-test-harness'
import { runRoundRobinWorkspaceSwitchContract } from './__tests__/revisit-round-robin-helper'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function renderPanelProbe(
  worktree: Worktree | null,
  observation: Observation,
  visible = true
): void {
  act(() => {
    root.render(
      <ConfirmationDialogContext.Provider value={ALWAYS_CONFIRM}>
        {worktree ? (
          <PanelProbe worktree={worktree} visible={visible} observation={observation} />
        ) : null}
      </ConfirmationDialogContext.Provider>
    )
  })
}

let container: HTMLDivElement
let root: Root
const initialStoreState = useAppStore.getState()

// Load the on-demand GitHub actions chunk up front; fake timers cannot advance a real import.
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

describe('pull request sidebar revisit caching and scale contract', () => {
  it.each([10, 100])(
    'keeps total details+properties reads at 2, 0 extra card/checks/comments reads, and 0 skeletons across %d leave/return cycles inside 15s',
    async (cycles) => {
      const addWin = vi.spyOn(window, 'addEventListener')
      const removeWin = vi.spyOn(window, 'removeEventListener')
      const addDoc = vi.spyOn(document, 'addEventListener')
      const removeDoc = vi.spyOn(document, 'removeEventListener')

      const { counts } = setupIpcHarness()
      const wtA = makeWorktree('wt-a', 'feature-42', 'head-a')
      const wtOther = makeWorktree('wt-other', 'clean-branch', 'head-other')
      const now = Date.now()
      seedStoreForPRs(
        [wtA, wtOther],
        [
          { branch: 'feature-42', pr: makePR(42), fetchedAt: now },
          { branch: 'clean-branch', pr: null, fetchedAt: now }
        ]
      )

      const obs = makeObservation()

      // Cold load PR #42 once.
      renderPanelProbe(wtA, obs)
      await act(async () => vi.advanceTimersByTimeAsync(10))
      expect(counts.prChecks).toBe(1)
      expect(counts.prComments).toBe(1)
      expect(counts.workItemDetails).toBe(1)
      expect(counts.hostedReviewProperties).toBe(1)

      // Baseline after cold load: every revisit inside 15s must add 0 reads and 0 skeletons.
      const baseline = { ...counts }
      obs.checksSkeletons = 0
      obs.commentsSkeletons = 0
      obs.detailsSkeletons = 0
      obs.accessSkeletons = 0

      for (let i = 0; i < cycles; i += 1) {
        if (i % 2 === 0) {
          // Tab switch: unmount then remount.
          renderPanelProbe(null, obs)
          await act(async () => vi.advanceTimersByTimeAsync(50))
          renderPanelProbe(wtA, obs)
          await act(async () => vi.advanceTimersByTimeAsync(50))
        } else {
          // Workspace switch: keep panel mounted, leave PR workspace, then return.
          renderPanelProbe(wtOther, obs)
          await act(async () => vi.advanceTimersByTimeAsync(50))
          renderPanelProbe(wtA, obs)
          await act(async () => vi.advanceTimersByTimeAsync(50))
        }
      }

      // Total details + properties across cold load + N / 10N cycles = 2.
      expect(counts.workItemDetails + counts.hostedReviewProperties).toBe(2)
      expect(counts.prForBranch - baseline.prForBranch).toBe(0)
      expect(counts.enqueuePRRefresh - baseline.enqueuePRRefresh).toBe(0)
      expect(counts.prChecks - baseline.prChecks).toBe(0)
      expect(counts.prComments - baseline.prComments).toBe(0)
      expect(obs.checksSkeletons).toBe(0)
      expect(obs.commentsSkeletons).toBe(0)
      expect(obs.detailsSkeletons).toBe(0)
      expect(obs.accessSkeletons).toBe(0)

      // Unmount leaves 0 pending timers and balanced window/document listeners.
      renderPanelProbe(null, obs)
      expect(vi.getTimerCount()).toBe(0)
      expect(removeWin.mock.calls.length).toBeGreaterThanOrEqual(addWin.mock.calls.length)
      expect(removeDoc.mock.calls.length).toBeGreaterThanOrEqual(addDoc.mock.calls.length)
      addWin.mockRestore()
      removeWin.mockRestore()
      addDoc.mockRestore()
      removeDoc.mockRestore()
    }
  )

  it('dedupes N overlapping mounts during a cold load to one read per source', async () => {
    const checksDeferred = Promise.withResolvers<PRCheckDetail[]>()
    const commentsDeferred = Promise.withResolvers<PRComment[]>()
    const detailsDeferred = Promise.withResolvers<GitHubWorkItemDetails | null>()
    const propsDeferred = Promise.withResolvers<HostedReviewPropertiesResult>()
    const { counts } = setupIpcHarness({
      checksDelay: () => checksDeferred.promise,
      commentsDelay: () => commentsDeferred.promise,
      detailsDelay: () => detailsDeferred.promise,
      propertiesDelay: () => propsDeferred.promise
    })
    const wt = makeWorktree('wt-overlap', 'feature-42')
    const pr = makePR(42)
    seedStoreForPRs([wt], [{ branch: 'feature-42', pr, fetchedAt: Date.now() }])

    const obs = makeObservation()
    act(() => {
      root.render(
        <ConfirmationDialogContext.Provider value={ALWAYS_CONFIRM}>
          {Array.from({ length: 10 }, (_, idx) => (
            <PanelProbe key={idx} worktree={wt} visible observation={obs} />
          ))}
        </ConfirmationDialogContext.Provider>
      )
    })
    await act(async () => vi.advanceTimersByTimeAsync(10))

    expect(counts.prChecks).toBe(1)
    expect(counts.prComments).toBe(1)
    expect(counts.workItemDetails).toBe(1)
    expect(counts.hostedReviewProperties).toBe(1)

    await act(async () => {
      checksDeferred.resolve(CHECK_SAMPLE)
      commentsDeferred.resolve(COMMENT_SAMPLE)
      detailsDeferred.resolve(makeDetails(pr))
      propsDeferred.resolve(PROPERTIES_SAMPLE)
      await Promise.resolve()
    })
    expect(counts.prChecks).toBe(1)
    expect(counts.prComments).toBe(1)
    expect(counts.workItemDetails).toBe(1)
    expect(counts.hostedReviewProperties).toBe(1)
  })

  it('skips forced conflict PR reads inside 15s and refreshes once past 15s', async () => {
    const { counts } = setupIpcHarness()
    const wt = makeWorktree('wt-conflict', 'feature-42')
    seedStoreForPRs(
      [wt],
      [
        {
          branch: 'feature-42',
          pr: makePR(42, { mergeable: 'CONFLICTING' }),
          fetchedAt: Date.now()
        }
      ]
    )
    const obs = makeObservation()

    renderPanelProbe(wt, obs)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(counts.prForBranch).toBe(0)

    const baselineEnqueues = counts.enqueuePRRefresh
    for (let i = 0; i < 10; i += 1) {
      renderPanelProbe(null, obs)
      await act(async () => vi.advanceTimersByTimeAsync(100))
      renderPanelProbe(wt, obs)
      await act(async () => vi.advanceTimersByTimeAsync(100))
    }
    expect(counts.prForBranch).toBe(0)
    expect(counts.enqueuePRRefresh - baselineEnqueues).toBe(0)

    renderPanelProbe(null, obs)
    await act(async () => vi.advanceTimersByTimeAsync(16_000))
    renderPanelProbe(wt, obs)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(counts.prForBranch).toBe(1)
  })

  it('re-reads a cached UNKNOWN mergeability PR card on return once older than 2.5s without re-reading checks, comments, details, or properties', async () => {
    const { counts } = setupIpcHarness()
    const wtUnknown = makeWorktree('wt-unknown', 'feature-unknown')
    const wtResolved = makeWorktree('wt-resolved', 'feature-resolved')
    const now = Date.now()
    seedStoreForPRs(
      [wtUnknown, wtResolved],
      [
        {
          branch: 'feature-unknown',
          pr: makePR(50, { mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }),
          fetchedAt: now
        },
        {
          branch: 'feature-resolved',
          pr: makePR(51, { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }),
          fetchedAt: now
        }
      ]
    )

    const obs = makeObservation()

    renderPanelProbe(wtUnknown, obs)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    renderPanelProbe(wtResolved, obs)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    renderPanelProbe(null, obs)

    const baseline = { ...counts }

    // Before 2.5s: 0 reads.
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    renderPanelProbe(wtUnknown, obs)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(counts.enqueuePRRefresh - baseline.enqueuePRRefresh).toBe(0)
    expect(counts.prChecks - baseline.prChecks).toBe(0)
    expect(counts.prComments - baseline.prComments).toBe(0)
    expect(counts.workItemDetails - baseline.workItemDetails).toBe(0)
    expect(counts.hostedReviewProperties - baseline.hostedReviewProperties).toBe(0)

    // Past 2.5s (at 3s, inside 15s): exactly 1 PR card read, 0 others.
    renderPanelProbe(null, obs)
    await act(async () => vi.advanceTimersByTimeAsync(2_000))
    renderPanelProbe(wtUnknown, obs)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(counts.enqueuePRRefresh - baseline.enqueuePRRefresh).toBe(1)
    expect(counts.prChecks - baseline.prChecks).toBe(0)
    expect(counts.prComments - baseline.prComments).toBe(0)
    expect(counts.workItemDetails - baseline.workItemDetails).toBe(0)
    expect(counts.hostedReviewProperties - baseline.hostedReviewProperties).toBe(0)

    // Resolved fresh PR at 3s: 0 reads.
    renderPanelProbe(wtResolved, obs)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(counts.enqueuePRRefresh - baseline.enqueuePRRefresh).toBe(1)
    expect(counts.prChecks - baseline.prChecks).toBe(0)
    expect(counts.prComments - baseline.prComments).toBe(0)
    expect(counts.workItemDetails - baseline.workItemDetails).toBe(0)
    expect(counts.hostedReviewProperties - baseline.hostedReviewProperties).toBe(0)
  })

  it('reads card+checks+comments (+3) past 15s when unchanged while keeping loading flags active and skeletons off, and re-reads details+properties (+1/+1) without loading when PR updatedAt moves', async () => {
    let pendingChecks: PromiseWithResolvers<PRCheckDetail[]> | null = null
    let pendingComments: PromiseWithResolvers<PRComment[]> | null = null
    const { counts } = setupIpcHarness({
      checks: [],
      comments: [],
      checksDelay: () => (pendingChecks ? pendingChecks.promise : Promise.resolve([])),
      commentsDelay: () => (pendingComments ? pendingComments.promise : Promise.resolve([]))
    })
    const wt = makeWorktree('wt-stale', 'feature-42')
    const prV1 = makePR(42, { updatedAt: '2026-12-16T10:00:00Z' })
    seedStoreForPRs([wt], [{ branch: 'feature-42', pr: prV1, fetchedAt: Date.now() }])

    const obs = makeObservation()

    renderPanelProbe(wt, obs)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    renderPanelProbe(null, obs)

    const baseline = { ...counts }
    obs.checksSkeletons = 0
    obs.commentsSkeletons = 0
    obs.detailsSkeletons = 0
    obs.accessSkeletons = 0
    pendingChecks = Promise.withResolvers<PRCheckDetail[]>()
    pendingComments = Promise.withResolvers<PRComment[]>()

    // Past 15s, PR unchanged: +3 (card + checks + comments), details +0, properties +0, 0 skeletons.
    await act(async () => vi.advanceTimersByTimeAsync(16_000))
    renderPanelProbe(wt, obs)
    await act(async () => vi.advanceTimersByTimeAsync(10))

    // Revalidating loaded data raises loading indicators (header spinner + AI-resolve disable) without flashing skeletons.
    expect(obs.latestModel?.checksLoading).toBe(true)
    expect(obs.latestModel?.commentsLoading).toBe(true)
    expect(obs.latestModel?.resolveCommentsWithAIDisabledReason).toBe('Comments are still loading.')
    expect(obs.checksSkeletons).toBe(0)
    expect(obs.commentsSkeletons).toBe(0)

    await act(async () => {
      pendingChecks!.resolve([])
      pendingComments!.resolve([])
      await Promise.resolve()
    })

    expect(obs.latestModel?.checksLoading).toBe(false)
    expect(obs.latestModel?.commentsLoading).toBe(false)
    expect(counts.enqueuePRRefresh - baseline.enqueuePRRefresh).toBe(1)
    expect(counts.prChecks - baseline.prChecks).toBe(1)
    expect(counts.prComments - baseline.prComments).toBe(1)
    expect(counts.workItemDetails - baseline.workItemDetails).toBe(0)
    expect(counts.hostedReviewProperties - baseline.hostedReviewProperties).toBe(0)
    expect(obs.checksSkeletons).toBe(0)
    expect(obs.commentsSkeletons).toBe(0)
    expect(obs.detailsSkeletons).toBe(0)
    expect(obs.accessSkeletons).toBe(0)

    // PR card updatedAt moves: details +1, properties +1, loading never true.
    const movedBaseline = { ...counts }
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    const key = getGitHubPRCacheKey(
      REPO.path,
      REPO.id,
      'feature-42',
      null,
      null,
      REPO.executionHostId,
      true
    )
    act(() => {
      useAppStore.setState((s) => ({
        prCache: {
          ...s.prCache,
          [key]: {
            data: makePR(42, { updatedAt: '2026-12-16T10:05:00Z' }),
            fetchedAt: Date.now()
          }
        }
      }))
    })
    await act(async () => vi.advanceTimersByTimeAsync(10))

    expect(counts.workItemDetails - movedBaseline.workItemDetails).toBe(1)
    expect(counts.hostedReviewProperties - movedBaseline.hostedReviewProperties).toBe(1)
    expect(obs.detailsSkeletons).toBe(0)
    expect(obs.accessSkeletons).toBe(0)

    // Head SHA push while a forced comments refresh is in flight must not leave commentsLoading stuck true.
    pendingChecks = null
    pendingComments = Promise.withResolvers<PRComment[]>()
    let headPushRead!: Promise<void>
    act(() => {
      headPushRead = obs.latestModel!.fetchComments({ force: true })
    })
    expect(obs.latestModel?.commentsLoading).toBe(true)
    act(() => {
      useAppStore.setState((s) => ({
        prCache: {
          ...s.prCache,
          [key]: { data: makePR(42, { headSha: 'sha-42-v2' }), fetchedAt: Date.now() }
        }
      }))
    })
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(obs.latestModel?.commentsLoading).toBe(true)
    await act(async () => {
      pendingComments!.resolve([])
      await headPushRead
    })
    expect(obs.latestModel?.commentsLoading).toBe(false)

    // Same invariant on manual Refresh: a head push mid-refresh must still clear commentsLoading.
    pendingComments = Promise.withResolvers<PRComment[]>()
    let manualRefreshPromise!: Promise<void>
    act(() => {
      manualRefreshPromise = obs.latestModel!.handleRefresh()
    })
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(obs.latestModel?.commentsLoading).toBe(true)
    act(() => {
      useAppStore.setState((s) => ({
        prCache: {
          ...s.prCache,
          [key]: { data: makePR(42, { headSha: 'sha-42-v3' }), fetchedAt: Date.now() }
        }
      }))
    })
    await act(async () => vi.advanceTimersByTimeAsync(10))
    await act(async () => {
      pendingComments!.resolve([])
      await manualRefreshPromise
    })
    expect(obs.latestModel?.commentsLoading).toBe(false)
  })

  it('fences comment edits and deletes against an in-flight comments read so stale data never reverts on return', async () => {
    let inflightRead: PromiseWithResolvers<PRComment[]> | null = null
    setupIpcHarness({
      commentsDelay: () => (inflightRead ? inflightRead.promise : Promise.resolve(COMMENT_SAMPLE))
    })
    const wt = makeWorktree('wt-race', 'feature-42')
    seedStoreForPRs([wt], [{ branch: 'feature-42', pr: makePR(42), fetchedAt: Date.now() }])

    const obs = makeObservation()

    renderPanelProbe(wt, obs)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(obs.latestModel?.comments.map((c) => c.body)).toEqual([
      'Initial comment body',
      'Second comment body'
    ])

    // Start a forced comments read (e.g., mutation re-read) and hold it pending with stale data.
    inflightRead = Promise.withResolvers<PRComment[]>()
    let editRaceRead!: Promise<void>
    act(() => {
      editRaceRead = obs.latestModel!.fetchComments({ force: true, userRefresh: true })
    })

    // Edit comment 101 while the read is still in flight.
    await act(async () => {
      await obs.latestModel!.handleEditComment(COMMENT_SAMPLE[0], 'Edited while read in flight')
    })

    // Resolve the stale pre-edit read: neither panel state nor cache may revert.
    await act(async () => {
      inflightRead!.resolve(COMMENT_SAMPLE)
      await editRaceRead
    })
    expect(obs.latestModel?.comments.map((c) => c.body)).toEqual([
      'Edited while read in flight',
      'Second comment body'
    ])

    // Leave and return inside 15s: edited text must remain.
    inflightRead = null
    renderPanelProbe(null, obs)
    await act(async () => vi.advanceTimersByTimeAsync(50))
    renderPanelProbe(wt, obs)
    expect(obs.latestModel?.comments.map((c) => c.body)).toEqual([
      'Edited while read in flight',
      'Second comment body'
    ])

    // Start another in-flight read and delete comment 102 before it settles.
    inflightRead = Promise.withResolvers<PRComment[]>()
    let deleteRaceRead!: Promise<void>
    act(() => {
      deleteRaceRead = obs.latestModel!.fetchComments({ force: true, userRefresh: true })
    })
    await act(async () => {
      await obs.latestModel!.handleDeleteComment(COMMENT_SAMPLE[1])
    })
    await act(async () => {
      inflightRead!.resolve(COMMENT_SAMPLE)
      await deleteRaceRead
    })
    expect(obs.latestModel?.comments.map((c) => c.id)).toEqual([101])

    // Leave and return inside 15s: deleted comment must stay gone.
    inflightRead = null
    renderPanelProbe(null, obs)
    await act(async () => vi.advanceTimersByTimeAsync(50))
    renderPanelProbe(wt, obs)
    expect(obs.latestModel?.comments.map((c) => c.id)).toEqual([101])
    await act(async () => vi.advanceTimersByTimeAsync(10))
  })

  it('does not serve a legacy checksCache entry whose headSha does not match the current PR head', async () => {
    const newHeadChecks: PRCheckDetail[] = [
      {
        name: 'new-head-check',
        status: 'completed',
        conclusion: 'success',
        url: 'https://github.com/acme/app/runs/2'
      }
    ]
    const { counts } = setupIpcHarness({ checks: newHeadChecks })
    const wt = makeWorktree('wt-legacy', 'feature-42')
    const now = Date.now()
    seedStoreForPRs(
      [wt],
      [{ branch: 'feature-42', pr: makePR(42, { headSha: 'sha-42-v2' }), fetchedAt: now }]
    )
    // Pre-populate a legacy key entry with an older/unknown headSha.
    const legacyKey = getGitHubRepoCacheKey(
      REPO.path,
      REPO.id,
      prChecksCacheSuffix(42, PR_REPO),
      null,
      null,
      REPO.executionHostId,
      true
    )
    useAppStore.setState({
      checksCache: {
        [legacyKey]: {
          data: CHECK_SAMPLE,
          fetchedAt: now,
          headSha: 'sha-42-v1'
        }
      }
    })

    const obs = makeObservation()
    renderPanelProbe(wt, obs)
    // Must not seed checks from the mismatched legacy entry.
    expect(obs.latestModel?.checks).toEqual([])
    expect(obs.latestModel?.checksLoaded).toBe(false)

    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(counts.prChecks).toBe(1)
    expect(obs.latestModel?.checks.map((c) => c.name)).toEqual(['new-head-check'])
  })

  it('persists comment edits/deletes, supports details Retry and body save with in-flight retirement, and forces details+properties on manual Refresh', async () => {
    let failDetails = true
    let inFlightSaveRead: PromiseWithResolvers<GitHubWorkItemDetails | null> | null = null
    const { counts } = setupIpcHarness({
      detailsDelay: async ({ number }) => {
        if (failDetails) {
          throw new Error('temporary details outage')
        }
        if (inFlightSaveRead) {
          const pending = inFlightSaveRead
          inFlightSaveRead = null
          return pending.promise
        }
        return makeDetails(makePR(number), 'fresh body from server')
      }
    })
    const wt = makeWorktree('wt-actions', 'feature-42')
    seedStoreForPRs([wt], [{ branch: 'feature-42', pr: makePR(42), fetchedAt: Date.now() }])

    const obs = makeObservation()

    // Cold details fails -> error reported, loading false.
    renderPanelProbe(wt, obs)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(obs.latestDetails?.error).toContain('temporary details outage')
    expect(obs.latestDetails?.loading).toBe(false)

    // Retry while still failing -> reports second failure (not suppressed by userAction).
    act(() => obs.latestDetails?.reloadDetails())
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(obs.latestDetails?.error).toContain('temporary details outage')
    expect(obs.latestDetails?.loading).toBe(false)

    // Retry succeeds -> loads details.
    failDetails = false
    act(() => obs.latestDetails?.reloadDetails())
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(obs.latestDetails?.details?.body).toBe('fresh body from server')
    expect(obs.latestDetails?.error).toBeNull()

    // Save body while a read is in flight -> retires old read and owes one begun after save.
    inFlightSaveRead = Promise.withResolvers<GitHubWorkItemDetails | null>()
    const staleInFlight = inFlightSaveRead
    await act(async () => {
      obs.latestDetails?.reloadDetails()
      await Promise.resolve()
    })
    const beforeSaveDetailsReads = counts.workItemDetails
    act(() => obs.latestDetails?.setBody('edited body saved locally'))
    expect(obs.latestDetails?.details?.body).toBe('edited body saved locally')
    // Old in-flight resolves with stale body -> must be dropped; owed replacement read runs.
    await act(async () => {
      staleInFlight.resolve(makeDetails(makePR(42), 'stale body from before save'))
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(counts.workItemDetails).toBe(beforeSaveDetailsReads + 1)
    expect(obs.latestDetails?.details?.body).toBe('fresh body from server')

    // Comment edit and delete persist across unmount/remount.
    await act(async () => {
      await obs.latestModel!.handleEditComment(COMMENT_SAMPLE[0], 'Edited comment body')
      await obs.latestModel!.handleDeleteComment(COMMENT_SAMPLE[1])
    })
    renderPanelProbe(null, obs)
    await act(async () => vi.advanceTimersByTimeAsync(50))
    renderPanelProbe(wt, obs)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(obs.latestModel?.comments.map((c) => c.body)).toEqual(['Edited comment body'])

    // Manual Refresh forces both details and cached-properties reads.
    const refreshBaseline = { ...counts }
    await act(async () => {
      await obs.latestModel!.handleRefresh()
    })
    expect(counts.workItemDetails - refreshBaseline.workItemDetails).toBe(1)
    expect(counts.hostedReviewProperties - refreshBaseline.hostedReviewProperties).toBe(1)
  })

  it('uses live uncached hostedReview.properties reads for GitLab reviewer toggles inside 30s', async () => {
    const { counts, glApi } = setupIpcHarness()
    const target = {
      provider: 'gitlab' as const,
      number: 77,
      projectRef: { host: 'gitlab.example.com', path: 'acme/app' }
    }
    const reviewer = {
      kind: 'user' as const,
      login: 'rev1',
      avatarUrl: '',
      id: 11,
      requested: false,
      state: null
    }
    let latestToggle: ((r: typeof reviewer) => void) | null = null
    function GitLabReviewersProbe(): null {
      const state = useInlineReviewers({
        repo: REPO,
        target,
        confirmed: [reviewer],
        snapshot: [reviewer],
        canEdit: true,
        allowsMultiple: true,
        onReload: () => {}
      })
      latestToggle = state.toggle
      return null
    }

    act(() => {
      root.render(<GitLabReviewersProbe />)
    })

    // Toggle twice inside 30s -> must perform two live hostedReview.properties reads.
    await act(async () => {
      latestToggle?.(reviewer)
      await vi.advanceTimersByTimeAsync(50)
    })
    await act(async () => {
      latestToggle?.({ ...reviewer, requested: true })
      await vi.advanceTimersByTimeAsync(50)
    })

    expect(counts.hostedReviewProperties).toBe(2)
    expect(glApi.updateMRReviewers).toHaveBeenCalledTimes(2)
  })

  it('retries failed details and properties reads once on revisit without looping, deduping overlapping mounts', async () => {
    let failDetails = true
    let failProperties = true
    let detailsDeferred: PromiseWithResolvers<GitHubWorkItemDetails | null> | null = null
    let propertiesDeferred: PromiseWithResolvers<HostedReviewPropertiesResult> | null = null
    const { counts } = setupIpcHarness({
      detailsDelay: ({ number }) => {
        if (detailsDeferred) {
          return detailsDeferred.promise
        }
        if (failDetails) {
          return Promise.reject(new Error('transient details failure'))
        }
        return Promise.resolve(makeDetails(makePR(number), 'recovered details'))
      },
      propertiesDelay: () => {
        if (propertiesDeferred) {
          return propertiesDeferred.promise
        }
        if (failProperties) {
          return Promise.reject(new Error('transient properties failure'))
        }
        return Promise.resolve({
          canClose: true,
          canReopen: false,
          canChangeDraft: true,
          canEditLabels: true,
          labels: [],
          canRequestReviewers: true,
          allowsMultipleReviewers: true,
          reviewers: []
        })
      }
    })
    const wt = makeWorktree('wt-fail', 'feature-42')
    seedStoreForPRs([wt], [{ branch: 'feature-42', pr: makePR(42), fetchedAt: Date.now() }])

    const obs = makeObservation()

    // Cold load fails for both details and properties; staying mounted (even across PR card refreshes) must not retry.
    renderPanelProbe(wt, obs)
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    expect(counts.workItemDetails).toBe(1)
    expect(counts.hostedReviewProperties).toBe(1)
    expect(obs.latestDetails?.error).toContain('transient details failure')
    expect(obs.latestAccess?.error).toBe(true)

    const prKey = getGitHubPRCacheKey(
      REPO.path,
      REPO.id,
      'feature-42',
      null,
      null,
      REPO.executionHostId,
      true
    )
    for (let i = 1; i <= 3; i += 1) {
      await act(async () => vi.advanceTimersByTimeAsync(5_000))
      act(() => {
        useAppStore.setState((s) => ({
          prCache: { ...s.prCache, [prKey]: { data: makePR(42), fetchedAt: Date.now() } }
        }))
      })
      await act(async () => vi.advanceTimersByTimeAsync(10))
    }
    expect(counts.workItemDetails).toBe(1)
    expect(counts.hostedReviewProperties).toBe(1)

    // Revisit with two overlapping mounts while the retry is in flight: deduped to +1 read each.
    renderPanelProbe(null, obs)
    await act(async () => vi.advanceTimersByTimeAsync(50))
    detailsDeferred = Promise.withResolvers<GitHubWorkItemDetails | null>()
    propertiesDeferred = Promise.withResolvers()
    act(() => {
      root.render(
        <ConfirmationDialogContext.Provider value={ALWAYS_CONFIRM}>
          <PanelProbe worktree={wt} visible observation={obs} />
          <PanelProbe worktree={wt} visible observation={obs} />
        </ConfirmationDialogContext.Provider>
      )
    })
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(counts.workItemDetails).toBe(2)
    expect(counts.hostedReviewProperties).toBe(2)

    // Still failing on the first revisit -> settles to error again with no retry loop while mounted.
    await act(async () => {
      detailsDeferred!.reject(new Error('still failing'))
      propertiesDeferred!.reject(new Error('still failing'))
      await vi.advanceTimersByTimeAsync(1_000)
    })
    expect(counts.workItemDetails).toBe(2)
    expect(counts.hostedReviewProperties).toBe(2)
    expect(obs.latestDetails?.error).toContain('still failing')
    expect(obs.latestAccess?.error).toBe(true)

    // Next revisit after transient outage clears -> recovers once, then caches normally.
    detailsDeferred = null
    propertiesDeferred = null
    failDetails = false
    failProperties = false
    renderPanelProbe(null, obs)
    await act(async () => vi.advanceTimersByTimeAsync(50))
    renderPanelProbe(wt, obs)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(counts.workItemDetails).toBe(3)
    expect(counts.hostedReviewProperties).toBe(3)
    expect(obs.latestDetails?.details?.body).toBe('recovered details')
    expect(obs.latestAccess?.error).toBe(false)

    // Subsequent revisit inside 15s hits cache (0 extra reads).
    renderPanelProbe(null, obs)
    await act(async () => vi.advanceTimersByTimeAsync(50))
    renderPanelProbe(wt, obs)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(counts.workItemDetails).toBe(3)
    expect(counts.hostedReviewProperties).toBe(3)
  })

  it('caps both module caches at 50 entries after visiting 60 PRs', async () => {
    setupIpcHarness()
    const obs = makeObservation()
    const worktrees = Array.from({ length: 60 }, (_, idx) =>
      makeWorktree(`wt-${idx + 1}`, `branch-${idx + 1}`)
    )
    const now = Date.now()
    seedStoreForPRs(
      worktrees,
      worktrees.map((_wt, idx) => ({
        branch: `branch-${idx + 1}`,
        pr: makePR(idx + 1),
        fetchedAt: now
      }))
    )

    for (const wt of worktrees) {
      renderPanelProbe(wt, obs)
      await act(async () => vi.advanceTimersByTimeAsync(5))
    }

    expect(workItemDetailsCache.size).toBe(50)
    expect(hostedReviewPropertiesCache.size).toBe(50)
  })

  it('bounds reads, skeletons, timers, and listeners across 10 workspaces switched round-robin 100 times inside and past 15s', async () => {
    const WORKSPACES = 10
    const SWITCHES = 100
    // 1s/switch -> 10s/round: odd rounds return at 10s (<15s), even at 20s (>15s); 110s total (<5 min).
    const STALE_RETURNS = SWITCHES / 2
    const result = await runRoundRobinWorkspaceSwitchContract({
      workspaces: WORKSPACES,
      switches: SWITCHES,
      stepMs: 1_000,
      renderProbe: (wt, obs) => renderPanelProbe(wt, obs)
    })

    expect([
      result.coldCounts.prChecks,
      result.coldCounts.prComments,
      result.coldCounts.workItemDetails,
      result.coldCounts.hostedReviewProperties
    ]).toEqual([WORKSPACES, WORKSPACES, WORKSPACES, WORKSPACES])
    expect(result.skeletons).toEqual({ checks: 0, comments: 0, details: 0, access: 0 })
    expect(result.insideGrace).toEqual({ card: 0, checks: 0, comments: 0 })
    expect(result.pastGrace).toEqual({
      card: STALE_RETURNS,
      checks: STALE_RETURNS,
      comments: STALE_RETURNS
    })

    // Tight upper bounds over the full run (10 cold + 50 inside-15s + 50 past-15s, 110s < 5 min).
    expect(
      result.totalCounts.prForBranch + result.totalCounts.enqueuePRRefresh
    ).toBeLessThanOrEqual(WORKSPACES + STALE_RETURNS)
    expect(result.totalCounts.prChecks).toBeLessThanOrEqual(WORKSPACES + STALE_RETURNS)
    expect(result.totalCounts.prComments).toBeLessThanOrEqual(WORKSPACES + STALE_RETURNS)
    expect(result.totalCounts.workItemDetails).toBeLessThanOrEqual(WORKSPACES)
    expect(result.totalCounts.hostedReviewProperties).toBeLessThanOrEqual(WORKSPACES)
    expect([workItemDetailsCache.size, hostedReviewPropertiesCache.size]).toEqual([
      WORKSPACES,
      WORKSPACES
    ])

    // Timers and listeners stay at single-workspace baseline (0 left for the 9 off-screen PRs) and clear on unmount.
    expect(result.baselineResources).toEqual({
      timers: 2,
      windowFocus: 1,
      docVisibility: 2,
      mutated: 1
    })
    expect(result.peakResources).toEqual(result.baselineResources)
    expect(result.unmountResources).toEqual({
      timers: 0,
      windowFocus: 0,
      docVisibility: 0,
      mutated: 0
    })
  })
})
