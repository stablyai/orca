// @vitest-environment happy-dom

/**
 * Perf contract guarding pull request sidebar revisit reads and skeleton churn:
 * returning to a cached PR inside the 15s grace window must issue 0 extra PR card,
 * checks, or comments IPC reads and render 0 skeletons across N and 10N cycles.
 */

import { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChecksPanelModel, type ChecksPanelModel } from './ChecksPanel'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useAppStore } from '@/store/index'
import { prChecksCacheSuffix } from '@/store/github/cache/cache-identity'
import {
  getGitHubPRCacheKey,
  getGitHubRepoCacheKey
} from '../../../../../shared/github/cache/github-cache-key'
import { derivePullRequestSidebarDetailsState } from './review-data/pull-request-sidebar-detail-state'
import type { PRCheckDetail } from '../../../../../shared/github/checks/check-types'
import type { PRComment } from '../../../../../shared/github/comments/comment-types'
import type { PRInfo } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const REPO: Repo = {
  id: 'repo-revisit-1',
  path: '/workspace/acme/app',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 0,
  executionHostId: 'local'
}

const PR_REPO = { host: 'github.com', owner: 'acme', repo: 'app' }
const ALWAYS_CONFIRM = async () => true

function makeWorktree(id: string, branch: string, head = 'head-1'): Worktree {
  return {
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
  }
}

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

const CHECK_SAMPLE: PRCheckDetail[] = [
  {
    name: 'unit-tests',
    status: 'completed',
    conclusion: 'success',
    url: 'https://github.com/acme/app/runs/1'
  }
]

const COMMENT_SAMPLE: PRComment[] = [
  {
    id: 101,
    author: 'alex',
    authorAvatarUrl: '',
    body: 'Initial comment body',
    createdAt: '2026-12-16T09:00:00Z',
    url: 'https://github.com/acme/app/pull/42#issuecomment-101',
    viewerDidAuthor: true
  },
  {
    id: 102,
    author: 'sam',
    authorAvatarUrl: '',
    body: 'Second comment body',
    createdAt: '2026-12-16T09:05:00Z',
    url: 'https://github.com/acme/app/pull/42#issuecomment-102',
    viewerDidAuthor: true
  }
]

type IpcCounts = {
  prForBranch: number
  enqueuePRRefresh: number
  prChecks: number
  prComments: number
}

function setupIpcHarness(options?: {
  checksDelay?: () => Promise<PRCheckDetail[]>
  commentsDelay?: () => Promise<PRComment[]>
  checks?: PRCheckDetail[]
  comments?: PRComment[]
}) {
  const counts: IpcCounts = {
    prForBranch: 0,
    enqueuePRRefresh: 0,
    prChecks: 0,
    prComments: 0
  }
  const checksPayload = options?.checks ?? CHECK_SAMPLE
  const commentsPayload = options?.comments ?? COMMENT_SAMPLE

  const ghApi = {
    prForBranch: vi.fn(async () => {
      counts.prForBranch += 1
      return makePR(42)
    }),
    enqueuePRRefresh: vi.fn(async () => {
      counts.enqueuePRRefresh += 1
      return { kind: 'queued' as const }
    }),
    prChecks: vi.fn(async () => {
      counts.prChecks += 1
      return options?.checksDelay ? options.checksDelay() : checksPayload
    }),
    prComments: vi.fn(async () => {
      counts.prComments += 1
      return options?.commentsDelay ? options.commentsDelay() : commentsPayload
    }),
    onWorkItemMutated: vi.fn(() => () => {}),
    updateIssueCommentBySlug: vi.fn(async () => ({ ok: true as const })),
    deleteIssueCommentBySlug: vi.fn(async () => ({ ok: true as const }))
  }

  const gitApi = {
    status: vi.fn(async () => ({
      entries: [],
      branch: 'feature-42',
      head: 'head-1',
      upstreamStatus: { hasUpstream: true, ahead: 0, behind: 0 }
    })),
    getUpstreamStatus: vi.fn(async () => ({ hasUpstream: true, ahead: 0, behind: 0 }))
  }

  const hostedReviewApi = {
    getCreationEligibility: vi.fn(async () => ({
      provider: 'github' as const,
      review: { number: 42, url: 'https://github.com/acme/app/pull/42' },
      canCreate: false,
      blockedReason: 'existing_review' as const,
      nextAction: 'open_existing_review' as const,
      reviewLookupOutcome: 'found' as const
    })),
    forBranch: vi.fn(async () => null)
  }

  vi.stubGlobal('api', {
    ...window.api,
    gh: { ...window.api?.gh, ...ghApi },
    git: { ...window.api?.git, ...gitApi },
    hostedReview: { ...window.api?.hostedReview, ...hostedReviewApi },
    runtime: {
      call: vi.fn(async ({ method }: { method: string }) => {
        if (method === 'git.status') {
          return {
            id: '1',
            ok: true,
            result: {
              entries: [],
              branch: 'feature-42',
              head: 'head-1',
              upstreamStatus: { hasUpstream: true, ahead: 0, behind: 0 }
            }
          }
        }
        if (method === 'git.upstreamStatus') {
          return { id: '2', ok: true, result: { hasUpstream: true, ahead: 0, behind: 0 } }
        }
        return { id: '3', ok: true, result: null }
      })
    }
  })

  return { counts, ghApi }
}

function seedStoreForPRs(
  worktrees: Worktree[],
  prs: { branch: string; pr: PRInfo; fetchedAt: number }[]
): void {
  const prCache: Record<string, { data: PRInfo | null; fetchedAt: number }> = {}
  for (const { branch, pr, fetchedAt } of prs) {
    const key = getGitHubPRCacheKey(
      REPO.path,
      REPO.id,
      branch,
      null,
      null,
      REPO.executionHostId,
      true
    )
    prCache[key] = { data: pr, fetchedAt }
  }
  useAppStore.setState({
    repos: [REPO],
    worktreesByRepo: { [REPO.id]: worktrees },
    prCache,
    checksCache: {},
    commentsCache: {},
    hostedReviewCache: {},
    prRefreshStates: {}
  })
}

type Observation = {
  checksSkeletons: number
  commentsSkeletons: number
  latestModel: ChecksPanelModel | null
}

function PanelProbe({
  worktree,
  visible,
  observation
}: {
  worktree: Worktree
  visible: boolean
  observation: Observation
}): null {
  const model = useChecksPanelModel({
    rightSidebarOpen: visible,
    rightSidebarTab: 'checks',
    isPanelVisible: visible,
    activeWorktree: worktree,
    activeWorktreeId: worktree.id
  })
  observation.latestModel = model
  const coldChecks = visible && Boolean(model.prNumber) && !model.checksLoaded && !model.checksError
  const coldComments =
    visible && Boolean(model.prNumber) && !model.commentsLoaded && !model.commentsError
  const derived = derivePullRequestSidebarDetailsState({
    isGitHub: Boolean(model.pr && model.repo),
    details: null,
    detailsLoading: false,
    detailsError: null,
    reviewDecision: model.activeReview?.reviewDecision,
    checks: model.checks,
    gitLabPipelineCheck: model.gitLabPipelineCheck,
    checksLoaded: model.checksLoaded,
    checksLoading: model.checksLoading,
    coldChecks,
    checksError: model.checksError,
    commentsCount: model.comments.length,
    commentsLoaded: model.commentsLoaded,
    commentsLoading: model.commentsLoading,
    coldComments,
    commentsError: model.commentsError
  })
  const showingChecksSkeleton =
    visible && Boolean(model.prNumber) && (coldChecks || derived.checks.status === 'loading')
  const showingCommentsSkeleton =
    visible &&
    Boolean(model.prNumber) &&
    (coldComments || (!model.commentsLoaded && derived.activity.status === 'loading'))
  useLayoutEffect(() => {
    if (showingChecksSkeleton) {
      observation.checksSkeletons += 1
    }
    if (showingCommentsSkeleton) {
      observation.commentsSkeletons += 1
    }
  }, [showingChecksSkeleton, showingCommentsSkeleton, observation])
  return null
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
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  useAppStore.setState(initialStoreState, true)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  useAppStore.setState(initialStoreState, true)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('pull request sidebar revisit panel policy', () => {
  it.each([10, 100])(
    'issues 0 extra PR card, checks, or comments reads and 0 skeletons across %d leave/return cycles inside 15s',
    async (cycles) => {
      const { counts } = setupIpcHarness()
      const wtA = makeWorktree('wt-a', 'feature-42', 'head-a')
      const wtB = makeWorktree('wt-b', 'feature-99', 'head-b')
      const now = Date.now()
      seedStoreForPRs(
        [wtA, wtB],
        [
          { branch: 'feature-42', pr: makePR(42), fetchedAt: now },
          { branch: 'feature-99', pr: makePR(99), fetchedAt: now }
        ]
      )

      const obs: Observation = { checksSkeletons: 0, commentsSkeletons: 0, latestModel: null }
      const renderPanel = (wt: Worktree | null) => {
        act(() => {
          root.render(
            <ConfirmationDialogContext.Provider value={ALWAYS_CONFIRM}>
              {wt ? <PanelProbe worktree={wt} visible observation={obs} /> : null}
            </ConfirmationDialogContext.Provider>
          )
        })
      }

      // Cold load both workspaces so both are cached inside the 15s grace window.
      renderPanel(wtA)
      await act(async () => vi.advanceTimersByTimeAsync(10))
      renderPanel(wtB)
      await act(async () => vi.advanceTimersByTimeAsync(10))
      expect(counts.prChecks).toBe(2)
      expect(counts.prComments).toBe(2)

      // Reset observation and IPC baseline after cold load.
      const baseline = { ...counts }
      obs.checksSkeletons = 0
      obs.commentsSkeletons = 0

      for (let i = 0; i < cycles; i += 1) {
        if (i % 2 === 0) {
          // Tab switch: unmount then remount the same PR panel.
          renderPanel(null)
          await act(async () => vi.advanceTimersByTimeAsync(50))
          renderPanel(wtA)
          await act(async () => vi.advanceTimersByTimeAsync(50))
        } else {
          // Workspace switch: keep panel mounted and switch between wtB and wtA.
          renderPanel(wtB)
          await act(async () => vi.advanceTimersByTimeAsync(50))
          renderPanel(wtA)
          await act(async () => vi.advanceTimersByTimeAsync(50))
        }
      }

      expect(counts.prForBranch - baseline.prForBranch).toBe(0)
      expect(counts.enqueuePRRefresh - baseline.enqueuePRRefresh).toBe(0)
      expect(counts.prChecks - baseline.prChecks).toBe(0)
      expect(counts.prComments - baseline.prComments).toBe(0)
      expect(obs.checksSkeletons).toBe(0)
      expect(obs.commentsSkeletons).toBe(0)

      // Unmount leaves 0 pending timers.
      renderPanel(null)
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  it('dedupes N overlapping mounts during a cold load to one read per source', async () => {
    const checksDeferred = Promise.withResolvers<PRCheckDetail[]>()
    const commentsDeferred = Promise.withResolvers<PRComment[]>()
    const { counts } = setupIpcHarness({
      checksDelay: () => checksDeferred.promise,
      commentsDelay: () => commentsDeferred.promise
    })
    const wt = makeWorktree('wt-overlap', 'feature-42')
    seedStoreForPRs([wt], [{ branch: 'feature-42', pr: makePR(42), fetchedAt: Date.now() }])

    const obs: Observation = { checksSkeletons: 0, commentsSkeletons: 0, latestModel: null }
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

    await act(async () => {
      checksDeferred.resolve(CHECK_SAMPLE)
      commentsDeferred.resolve(COMMENT_SAMPLE)
      await Promise.resolve()
    })
    expect(counts.prChecks).toBe(1)
    expect(counts.prComments).toBe(1)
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
    const obs: Observation = { checksSkeletons: 0, commentsSkeletons: 0, latestModel: null }
    const renderPanel = (mounted: boolean) =>
      act(() => {
        root.render(
          <ConfirmationDialogContext.Provider value={ALWAYS_CONFIRM}>
            {mounted ? <PanelProbe worktree={wt} visible observation={obs} /> : null}
          </ConfirmationDialogContext.Provider>
        )
      })

    // Cold load populates checks/comments; PR card itself is fresh (0s old) so conflict refresh skips.
    renderPanel(true)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(counts.prForBranch).toBe(0)

    const baselineEnqueues = counts.enqueuePRRefresh
    for (let i = 0; i < 10; i += 1) {
      renderPanel(false)
      await act(async () => vi.advanceTimersByTimeAsync(100))
      renderPanel(true)
      await act(async () => vi.advanceTimersByTimeAsync(100))
    }
    expect(counts.prForBranch).toBe(0)
    expect(counts.enqueuePRRefresh - baselineEnqueues).toBe(0)

    // Past 15s: returning triggers the forced conflict read once.
    renderPanel(false)
    await act(async () => vi.advanceTimersByTimeAsync(16_000))
    renderPanel(true)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(counts.prForBranch).toBe(1)
  })

  it('re-reads a cached UNKNOWN mergeability PR card on return once older than 2.5s without re-reading checks or comments', async () => {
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

    const obs: Observation = { checksSkeletons: 0, commentsSkeletons: 0, latestModel: null }
    const renderPanel = (wt: Worktree | null) =>
      act(() => {
        root.render(
          <ConfirmationDialogContext.Provider value={ALWAYS_CONFIRM}>
            {wt ? <PanelProbe worktree={wt} visible observation={obs} /> : null}
          </ConfirmationDialogContext.Provider>
        )
      })

    // Cold load both PRs to warm checks/comments caches.
    renderPanel(wtUnknown)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    renderPanel(wtResolved)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    renderPanel(null)

    const baseline = { ...counts }

    // Before 2.5s (at 1s): UNKNOWN PR does not enqueue a card read yet.
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    renderPanel(wtUnknown)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(counts.enqueuePRRefresh - baseline.enqueuePRRefresh).toBe(0)
    expect(counts.prChecks - baseline.prChecks).toBe(0)
    expect(counts.prComments - baseline.prComments).toBe(0)

    // Past 2.5s (at 3s, still inside 15s): UNKNOWN PR enqueues exactly 1 PR card read, 0 checks/comments.
    renderPanel(null)
    await act(async () => vi.advanceTimersByTimeAsync(2_000))
    renderPanel(wtUnknown)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(counts.enqueuePRRefresh - baseline.enqueuePRRefresh).toBe(1)
    expect(counts.prChecks - baseline.prChecks).toBe(0)
    expect(counts.prComments - baseline.prComments).toBe(0)

    // Resolved fresh PR at the same age (3s): 0 reads.
    renderPanel(wtResolved)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(counts.enqueuePRRefresh - baseline.enqueuePRRefresh).toBe(1)
    expect(counts.prChecks - baseline.prChecks).toBe(0)
    expect(counts.prComments - baseline.prComments).toBe(0)
  })

  it('reads PR card, checks, and comments (+3) past 15s while keeping loading flags active and skeletons off on seeded empty data', async () => {
    let pendingChecks: PromiseWithResolvers<PRCheckDetail[]> | null = null
    let pendingComments: PromiseWithResolvers<PRComment[]> | null = null
    const { counts } = setupIpcHarness({
      checks: [],
      comments: [],
      checksDelay: () => (pendingChecks ? pendingChecks.promise : Promise.resolve([])),
      commentsDelay: () => (pendingComments ? pendingComments.promise : Promise.resolve([]))
    })
    const wt = makeWorktree('wt-empty', 'feature-42')
    seedStoreForPRs([wt], [{ branch: 'feature-42', pr: makePR(42), fetchedAt: Date.now() }])

    const obs: Observation = { checksSkeletons: 0, commentsSkeletons: 0, latestModel: null }
    const renderPanel = (mounted: boolean) =>
      act(() => {
        root.render(
          <ConfirmationDialogContext.Provider value={ALWAYS_CONFIRM}>
            {mounted ? <PanelProbe worktree={wt} visible observation={obs} /> : null}
          </ConfirmationDialogContext.Provider>
        )
      })

    renderPanel(true)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    renderPanel(false)

    const baseline = { ...counts }
    obs.checksSkeletons = 0
    obs.commentsSkeletons = 0
    pendingChecks = Promise.withResolvers<PRCheckDetail[]>()
    pendingComments = Promise.withResolvers<PRComment[]>()

    await act(async () => vi.advanceTimersByTimeAsync(16_000))
    renderPanel(true)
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
    expect(obs.checksSkeletons).toBe(0)
    expect(obs.commentsSkeletons).toBe(0)

    // Head SHA push while a forced comments refresh is in flight must not leave commentsLoading stuck true.
    pendingChecks = null
    pendingComments = Promise.withResolvers<PRComment[]>()
    let headPushRead!: Promise<void>
    act(() => {
      headPushRead = obs.latestModel!.fetchComments({ force: true })
    })
    expect(obs.latestModel?.commentsLoading).toBe(true)
    const prKey = getGitHubPRCacheKey(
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
          [prKey]: { data: makePR(42, { headSha: 'sha-42-v2' }), fetchedAt: Date.now() }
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
          [prKey]: { data: makePR(42, { headSha: 'sha-42-v3' }), fetchedAt: Date.now() }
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

    const obs: Observation = { checksSkeletons: 0, commentsSkeletons: 0, latestModel: null }
    const renderPanel = (mounted: boolean) =>
      act(() => {
        root.render(
          <ConfirmationDialogContext.Provider value={ALWAYS_CONFIRM}>
            {mounted ? <PanelProbe worktree={wt} visible observation={obs} /> : null}
          </ConfirmationDialogContext.Provider>
        )
      })

    renderPanel(true)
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
    renderPanel(false)
    await act(async () => vi.advanceTimersByTimeAsync(50))
    renderPanel(true)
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
    renderPanel(false)
    await act(async () => vi.advanceTimersByTimeAsync(50))
    renderPanel(true)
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

    const obs: Observation = { checksSkeletons: 0, commentsSkeletons: 0, latestModel: null }
    act(() => {
      root.render(
        <ConfirmationDialogContext.Provider value={ALWAYS_CONFIRM}>
          <PanelProbe worktree={wt} visible observation={obs} />
        </ConfirmationDialogContext.Provider>
      )
    })
    // Must not seed checks from the mismatched legacy entry.
    expect(obs.latestModel?.checks).toEqual([])
    expect(obs.latestModel?.checksLoaded).toBe(false)

    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(counts.prChecks).toBe(1)
    expect(obs.latestModel?.checks.map((c) => c.name)).toEqual(['new-head-check'])
  })

  it.each([10, 100])(
    'persists %d comment edits and a delete into commentsCache with 0 extra comments reads on return',
    async (edits) => {
      const { counts, ghApi } = setupIpcHarness()
      const wt = makeWorktree('wt-mut', 'feature-42')
      seedStoreForPRs([wt], [{ branch: 'feature-42', pr: makePR(42), fetchedAt: Date.now() }])

      const obs: Observation = { checksSkeletons: 0, commentsSkeletons: 0, latestModel: null }
      const renderPanel = (mounted: boolean) =>
        act(() => {
          root.render(
            <ConfirmationDialogContext.Provider value={ALWAYS_CONFIRM}>
              {mounted ? <PanelProbe worktree={wt} visible observation={obs} /> : null}
            </ConfirmationDialogContext.Provider>
          )
        })

      renderPanel(true)
      await act(async () => vi.advanceTimersByTimeAsync(10))
      expect(obs.latestModel?.comments.map((c) => c.body)).toEqual([
        'Initial comment body',
        'Second comment body'
      ])
      expect(counts.prComments).toBe(1)

      for (let i = 1; i <= edits; i += 1) {
        await act(async () => {
          await obs.latestModel!.handleEditComment(COMMENT_SAMPLE[0], `Edit ${i}`)
        })
      }

      // Leave and return inside 15s: the last edit must be seeded immediately.
      renderPanel(false)
      await act(async () => vi.advanceTimersByTimeAsync(50))
      renderPanel(true)
      expect(obs.latestModel?.comments.map((c) => c.body)).toEqual([
        `Edit ${edits}`,
        'Second comment body'
      ])

      await act(async () => {
        await obs.latestModel!.handleDeleteComment(COMMENT_SAMPLE[1])
      })

      // Leave and return inside 15s: deleted comment must stay gone.
      renderPanel(false)
      await act(async () => vi.advanceTimersByTimeAsync(50))
      renderPanel(true)
      expect(obs.latestModel?.comments.map((c) => c.id)).toEqual([101])
      await act(async () => vi.advanceTimersByTimeAsync(10))
      expect(ghApi.updateIssueCommentBySlug).toHaveBeenCalledTimes(edits)
      expect(counts.prComments).toBe(1)
    }
  )
})
