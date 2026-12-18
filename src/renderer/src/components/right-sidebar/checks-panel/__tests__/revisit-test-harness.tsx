import { useLayoutEffect } from 'react'
import { vi } from 'vitest'
import { useChecksPanelModel, type ChecksPanelModel } from '../ChecksPanel'
import { usePullRequestSidebarDetails } from '../review-data/use-pull-request-sidebar-details'
import { useHostedReviewAccess } from '../review-data/use-hosted-review-access'
import { derivePullRequestSidebarDetailsState } from '../review-data/pull-request-sidebar-detail-state'
import { useAppStore } from '@/store/index'
import { getGitHubPRCacheKey } from '../../../../../../shared/github/cache/github-cache-key'
import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'
import type { PRComment } from '../../../../../../shared/github/comments/comment-types'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '../../../../../../shared/github/work-items/work-item-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { HostedReviewPropertiesResult } from '../../../../../../shared/rpc-contract/source-control/hosted-review-params'
import type { Worktree } from '../../../../../../shared/worktree/types'

export const REPO: Repo = {
  id: 'repo-revisit-1',
  path: '/workspace/acme/app',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 0,
  executionHostId: 'local'
}

export const PR_REPO = { host: 'github.com', owner: 'acme', repo: 'app' }
export const ALWAYS_CONFIRM = async () => true

export function makeWorktree(id: string, branch: string, head = 'head-1'): Worktree {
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

export function makePR(number: number, overrides: Partial<PRInfo> = {}): PRInfo {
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

export function makeDetails(pr: PRInfo, body = 'PR description body'): GitHubWorkItemDetails {
  return {
    body,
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
  }
}

export const PROPERTIES_SAMPLE: HostedReviewPropertiesResult = {
  canClose: true,
  canReopen: false,
  canChangeDraft: true,
  canEditLabels: true,
  labels: [{ name: 'bug', color: 'd73a4a' }],
  canRequestReviewers: true,
  allowsMultipleReviewers: true,
  reviewers: [{ kind: 'user', login: 'rev1', avatarUrl: '', id: 11, requested: false, state: null }]
}

export const CHECK_SAMPLE: PRCheckDetail[] = [
  {
    name: 'unit-tests',
    status: 'completed',
    conclusion: 'success',
    url: 'https://github.com/acme/app/runs/1'
  }
]

export const COMMENT_SAMPLE: PRComment[] = [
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

export type IpcCounts = {
  prForBranch: number
  enqueuePRRefresh: number
  prChecks: number
  prComments: number
  workItemDetails: number
  hostedReviewProperties: number
}

export function setupIpcHarness(options?: {
  checksDelay?: () => Promise<PRCheckDetail[]>
  commentsDelay?: () => Promise<PRComment[]>
  detailsDelay?: (args: { number: number }) => Promise<GitHubWorkItemDetails | null>
  propertiesDelay?: () => Promise<HostedReviewPropertiesResult>
  prForBranchReply?: () => Promise<PRInfo | null>
  onEnqueuePRRefresh?: (args: { candidate?: { cacheKey?: string } }) => void | Promise<void>
  checks?: PRCheckDetail[]
  comments?: PRComment[]
}) {
  const counts: IpcCounts = {
    prForBranch: 0,
    enqueuePRRefresh: 0,
    prChecks: 0,
    prComments: 0,
    workItemDetails: 0,
    hostedReviewProperties: 0
  }
  const checksPayload = options?.checks ?? CHECK_SAMPLE
  const commentsPayload = options?.comments ?? COMMENT_SAMPLE
  let activeWorkItemMutatedListeners = 0

  const ghApi = {
    prForBranch: vi.fn(async () => {
      counts.prForBranch += 1
      return options?.prForBranchReply ? options.prForBranchReply() : makePR(42)
    }),
    enqueuePRRefresh: vi.fn(async (args?: { candidate?: { cacheKey?: string } }) => {
      counts.enqueuePRRefresh += 1
      await options?.onEnqueuePRRefresh?.(args ?? {})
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
    workItemDetails: vi.fn(async (args: { number: number }) => {
      counts.workItemDetails += 1
      return options?.detailsDelay ? options.detailsDelay(args) : makeDetails(makePR(args.number))
    }),
    onWorkItemMutated: vi.fn(() => {
      activeWorkItemMutatedListeners += 1
      let active = true
      return () => {
        if (active) {
          active = false
          activeWorkItemMutatedListeners -= 1
        }
      }
    }),
    updateIssueCommentBySlug: vi.fn(async () => ({ ok: true as const })),
    deleteIssueCommentBySlug: vi.fn(async () => ({ ok: true as const }))
  }

  const gitApi = {
    status: vi.fn(async (args?: { worktreePath?: string }) => {
      const worktree = args?.worktreePath
        ? Object.values(useAppStore.getState().worktreesByRepo)
            .flat()
            .find((wt) => wt.path === args.worktreePath)
        : undefined
      return {
        entries: [],
        branch: worktree?.branch?.replace(/^refs\/heads\//, '') ?? 'feature-42',
        head: worktree?.head ?? 'head-1',
        upstreamStatus: { hasUpstream: true, ahead: 0, behind: 0 }
      }
    }),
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

  const glApi = {
    updateMRReviewers: vi.fn(async () => ({ ok: true as const }))
  }

  vi.stubGlobal('api', {
    ...window.api,
    gh: { ...window.api?.gh, ...ghApi },
    gl: { ...window.api?.gl, ...glApi },
    git: { ...window.api?.git, ...gitApi },
    hostedReview: { ...window.api?.hostedReview, ...hostedReviewApi },
    runtime: {
      call: vi.fn(async ({ method }: { method: string }) => {
        if (method === 'hostedReview.properties') {
          counts.hostedReviewProperties += 1
          const result = options?.propertiesDelay
            ? await options.propertiesDelay()
            : PROPERTIES_SAMPLE
          return { id: 'prop', ok: true, result }
        }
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

  return {
    counts,
    ghApi,
    glApi,
    getActiveWorkItemMutatedListeners: () => activeWorkItemMutatedListeners
  }
}

export function seedStoreForPRs(
  worktrees: Worktree[],
  prs: { branch: string; pr: PRInfo | null; fetchedAt: number }[],
  repo: Repo = REPO
): void {
  const prCache: Record<string, { data: PRInfo | null; fetchedAt: number }> = {}
  for (const { branch, pr, fetchedAt } of prs) {
    const key = getGitHubPRCacheKey(
      repo.path,
      repo.id,
      branch,
      null,
      null,
      repo.executionHostId,
      true
    )
    prCache[key] = { data: pr, fetchedAt }
  }
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { [repo.id]: worktrees },
    prCache,
    checksCache: {},
    commentsCache: {},
    hostedReviewCache: {},
    prRefreshStates: {}
  })
}

export type Observation = {
  checksSkeletons: number
  commentsSkeletons: number
  detailsSkeletons: number
  accessSkeletons: number
  latestModel: ChecksPanelModel | null
  latestDetails: ReturnType<typeof usePullRequestSidebarDetails> | null
  latestAccess: ReturnType<typeof useHostedReviewAccess> | null
}

export function makeObservation(): Observation {
  return {
    checksSkeletons: 0,
    commentsSkeletons: 0,
    detailsSkeletons: 0,
    accessSkeletons: 0,
    latestModel: null,
    latestDetails: null,
    latestAccess: null
  }
}

export function PanelProbe({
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
  const githubPr = model.activeReview?.provider === 'github' ? model.pr : null
  const detailsHook = usePullRequestSidebarDetails(
    model.repo,
    githubPr,
    model.isPanelVisible,
    model.prFetchedAt
  )
  const accessHook = useHostedReviewAccess(
    model.repo,
    model.activeReview,
    model.pr?.prRepo,
    model.isPanelVisible
  )
  observation.latestModel = model
  observation.latestDetails = detailsHook
  observation.latestAccess = accessHook

  const coldChecks = visible && Boolean(model.prNumber) && !model.checksLoaded && !model.checksError
  const coldComments =
    visible && Boolean(model.prNumber) && !model.commentsLoaded && !model.commentsError
  const derived = derivePullRequestSidebarDetailsState({
    isGitHub: Boolean(githubPr && model.repo),
    details: detailsHook.details,
    detailsLoading: detailsHook.loading,
    detailsError: detailsHook.error,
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
    Boolean(githubPr) && (coldChecks || derived.checks.status === 'loading')
  const showingCommentsSkeleton =
    Boolean(githubPr) &&
    (coldComments || (!model.commentsLoaded && derived.activity.status === 'loading'))
  const showingDetailsSkeleton =
    Boolean(githubPr) && (derived.description.status === 'loading' || detailsHook.loading)
  const showingAccessSkeleton = Boolean(githubPr) && accessHook.loading
  useLayoutEffect(() => {
    if (showingChecksSkeleton) {
      observation.checksSkeletons += 1
    }
    if (showingCommentsSkeleton) {
      observation.commentsSkeletons += 1
    }
    if (showingDetailsSkeleton) {
      observation.detailsSkeletons += 1
    }
    if (showingAccessSkeleton) {
      observation.accessSkeletons += 1
    }
  }, [
    showingChecksSkeleton,
    showingCommentsSkeleton,
    showingDetailsSkeleton,
    showingAccessSkeleton,
    observation
  ])
  return null
}
