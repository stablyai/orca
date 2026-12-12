import React from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import type { ChecksPanelActiveContentModel } from '../right-sidebar/checks-panel/presentation/active-content-props'
import type { HostedReviewInfo } from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { PRCheckDetail } from '../../../../shared/github/checks/check-types'
import type { PRComment } from '../../../../shared/github/comments/comment-types'
import type { PRInfo } from '../../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { PullRequestTabView } from './PullRequestTabView'

// Synthetic data only: invented repo, authors, branches, checks and comments.
const FIXTURE_REPO: Repo = {
  id: 'fixture-repo',
  path: '/fixture/sample-repo',
  displayName: 'sample-repo',
  badgeColor: '#6366f1',
  addedAt: 1_700_000_000_000,
  kind: 'git'
}

const FIXTURE_WORKTREE: Worktree = {
  id: 'fixture-wt-1',
  repoId: 'fixture-repo',
  path: '/fixture/sample-repo/wt-sync',
  head: 'e4f8a31',
  branch: 'refs/heads/feature/sync-backoff',
  isBare: false,
  isMainWorktree: false,
  displayName: 'sync-backoff',
  comment: '',
  linkedIssue: null,
  linkedLinearIssue: null,
  linkedPR: 482,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1_700_000_000_000
}

const makeCheck = (
  name: string,
  conclusion: PRCheckDetail['conclusion'],
  id: number,
  extra?: Partial<PRCheckDetail>
): PRCheckDetail => ({
  name,
  status: conclusion ? 'completed' : 'in_progress',
  conclusion,
  url: `https://example.com/sample-org/sample-repo/runs/${id}`,
  checkRunId: id,
  ...extra
})

const BASE_CHECKS: PRCheckDetail[] = [
  makeCheck('CI / unit tests', 'failure', 101, {
    startedAt: '2026-01-05T09:00:00Z',
    completedAt: '2026-01-05T09:02:03Z'
  }),
  makeCheck('CI / build (macos)', null, 102),
  makeCheck('CI / lint', 'success', 103),
  makeCheck('CI / typecheck', 'success', 104)
]

const SAMPLE_COMMENTS: PRComment[] = [
  {
    id: 1,
    author: 'review-bot[bot]',
    authorAvatarUrl: '',
    isBot: true,
    body: 'No blocking issues. One suggestion on `backoff.ts` to cap jitter at 30s.',
    createdAt: '2026-01-05T08:00:00Z',
    url: 'https://example.com/sample-org/sample-repo/pull/482#issuecomment-1'
  },
  {
    id: 2,
    author: 'rev-one',
    authorAvatarUrl: '',
    body: 'Should the delay reset after a successful push? Otherwise the next outage starts at the cap.',
    createdAt: '2026-01-05T08:20:00Z',
    url: 'https://example.com/sample-org/sample-repo/pull/482#discussion_r2',
    path: 'src/sync/worker.ts',
    line: 48,
    threadId: 'thread-1',
    isResolved: false
  },
  {
    id: 3,
    author: 'sample-author',
    authorAvatarUrl: '',
    body: 'Yes. Reset in the success branch, pushed in `e4f8a31`.',
    createdAt: '2026-01-05T08:48:00Z',
    url: 'https://example.com/sample-org/sample-repo/pull/482#discussion_r3',
    path: 'src/sync/worker.ts',
    line: 48,
    threadId: 'thread-1',
    isResolved: false
  }
]

const SAMPLE_STACK: PRInfo['stack'] = {
  number: 480,
  position: 2,
  size: 3,
  baseRefName: 'main',
  entries: (
    [
      [485, 'Show retry counts in the status bar', 'open', 3, 'pending', 'MERGEABLE'],
      [482, 'Add retry backoff to the sync worker', 'open', 2, 'failure', 'CONFLICTING'],
      [480, 'Extract the sync batch helper', 'merged', 1, 'success', 'MERGEABLE']
    ] as const
  ).map(([number, title, state, position, checksStatus, mergeable]) => ({
    number,
    title,
    state,
    url: `https://example.com/pull/${number}`,
    position,
    checksStatus,
    mergeable
  }))
}

function makeModel(overrides: {
  review: HostedReviewInfo
  checks: PRCheckDetail[]
  pr?: PRInfo | null
  activeConflictReview?: HostedReviewInfo | null
  gitLabPipelineCheck?: PRCheckDetail | null
  activeGitLabReview?: (HostedReviewInfo & { provider: 'gitlab' }) | null
}): ChecksPanelActiveContentModel {
  const noop = () => {}
  const noopAsync = async () => {}
  return {
    activeConnectionId: null,
    activeSourceControlLaunchPlatform: 'linux',
    activeWorktree: FIXTURE_WORKTREE,
    activeWorktreeId: FIXTURE_WORKTREE.id,
    agentComposerState: null,
    checks: overrides.checks,
    checksError: null,
    checksLoaded: true,
    checksLoading: false,
    claimedCommentResolutionRef: { current: null },
    commentResolutionLaunchAcceptedRef: { current: false },
    comments: SAMPLE_COMMENTS,
    commentsLoaded: true,
    commentsLoading: false,
    commentsSelectionClearRequest: null,
    conflictDetailsRefreshing: false,
    detachedHeadDisplay: null,
    editingTitle: false,
    gitLabPipelineCheck: overrides.gitLabPipelineCheck ?? null,
    isFixingChecksWithAI: false,
    isRefreshing: false,
    isResolvingConflictsWithAI: false,
    pendingCommentResolutionRef: { current: null },
    repo: FIXTURE_REPO,
    saveLaunchActionDefault: noopAsync,
    setAgentComposerState: noop,
    settings: getDefaultSettings('/fixture/home'),
    titleDraft: overrides.review.title,
    titleInputRef: { current: null },
    titleSaving: false,
    setTitleDraft: noop,
    activeConflictReview: overrides.activeConflictReview ?? null,
    activeGitLabReview: overrides.activeGitLabReview ?? null,
    activeReview: overrides.review,
    linkedGitLabMR: overrides.review.provider === 'gitlab' ? overrides.review.number : null,
    pr: overrides.pr ?? null,
    setChecksPanelContentRef: noop,
    canTargetPRComments: true,
    aiActionDisabledReason: undefined,
    fixChecksDisabledReason: undefined,
    commentsDisabledReason: undefined,
    resolveCommentsWithAIDisabledReason: undefined,
    handleResolve: async () => true,
    getGitLabProjectRef: () => null,
    handleLoadCheckDetails: async (check) =>
      check.conclusion === 'failure'
        ? {
            name: check.name,
            status: check.status,
            conclusion: check.conclusion,
            url: check.url,
            detailsUrl: check.url,
            startedAt: check.startedAt ?? null,
            completedAt: check.completedAt ?? null,
            title: check.name,
            summary: '1 test failed in src/sync/backoff.test.ts',
            text: null,
            annotations: [
              {
                path: 'src/sync/backoff.test.ts',
                startLine: 14,
                endLine: 14,
                annotationLevel: 'failure',
                title: 'AssertionError',
                message: 'Expected retry delay 31200 to be <= 30000',
                rawDetails: null
              }
            ],
            jobs: [
              {
                id: 101,
                name: check.name,
                status: 'completed',
                conclusion: 'failure',
                startedAt: check.startedAt ?? null,
                completedAt: check.completedAt ?? null,
                url: check.url,
                logTail: 'FAIL src/sync/backoff.test.ts > caps exponential delay at 30s',
                logState: 'available',
                steps: [
                  {
                    name: 'Run unit tests',
                    status: 'completed',
                    conclusion: 'failure',
                    startedAt: null,
                    completedAt: null
                  }
                ]
              }
            ]
          }
        : null,
    handleAddPRComment: async () => ({ ok: true }),
    handleDeleteComment: noopAsync,
    handleEditComment: async () => true,
    handleReplyToComment: async () => ({ ok: true }),
    handleSetReaction: async () => true,
    handleCancelEdit: noop,
    handleSaveTitle: noopAsync,
    handleStartEdit: noop,
    handleTitleKeyDown: noop,
    refreshHostedReviewAfterMutation: noopAsync,
    handleFixChecksWithAI: noopAsync,
    handleLinkAnotherReview: noop,
    handleOpenPR: noop,
    handleOpenStackPR: noop,
    handleUnlinkReview: noopAsync,
    handleRefresh: noopAsync,
    manualRefreshError: null,
    handleResolveCommentsWithAI: noopAsync,
    handleResolveConflictsWithAI: noopAsync,
    sourceControlAiActionsVisible: true,
    stateRequestKey: `fixture:${overrides.review.provider}:${overrides.review.number}`
  }
}

function makePR(review: HostedReviewInfo, withStack = false): PRInfo {
  return {
    ...review,
    checksStatus: review.status,
    headSha: 'e4f8a31',
    baseRefName: review.baseRefName ?? 'main',
    stack: withStack ? SAMPLE_STACK : undefined
  }
}

function renderTab(model: ChecksPanelActiveContentModel): React.JSX.Element {
  return (
    <ConfirmationDialogProvider>
      <div className="h-[820px] w-full bg-background text-foreground">
        <PullRequestTabView
          model={model}
          refreshError={null}
          coldChecks={false}
          coldComments={false}
          commentsError={null}
        />
      </div>
    </ConfirmationDialogProvider>
  )
}

const failingReview: HostedReviewInfo = {
  provider: 'github',
  number: 482,
  title: 'Add retry backoff to the sync worker',
  state: 'open',
  url: 'https://example.com/sample-org/sample-repo/pull/482',
  status: 'failure',
  checksSummary: { total: 4, passed: 2, failed: 1, pending: 1, neutral: 0, state: 'failure' },
  updatedAt: '2026-01-05T09:02:00Z',
  mergeable: 'MERGEABLE',
  reviewDecision: 'CHANGES_REQUESTED',
  baseRefName: 'main',
  conflictSummary: { baseRef: 'main', commitsBehind: 3, baseCommit: '7c41d0e', files: [] }
}

const runningReview: HostedReviewInfo = {
  ...failingReview,
  status: 'pending',
  checksSummary: { total: 3, passed: 2, failed: 0, pending: 1, neutral: 0, state: 'pending' },
  reviewDecision: 'REVIEW_REQUIRED'
}

const conflictsReview: HostedReviewInfo = {
  ...failingReview,
  status: 'success',
  checksSummary: { total: 2, passed: 2, failed: 0, pending: 0, neutral: 0, state: 'success' },
  mergeable: 'CONFLICTING',
  conflictSummary: {
    baseRef: 'main',
    commitsBehind: 3,
    baseCommit: '7c41d0e',
    files: ['src/sync/worker.ts', 'src/sync/logger.ts']
  }
}

const mergedReview: HostedReviewInfo = {
  ...failingReview,
  state: 'merged',
  status: 'success',
  checksSummary: { total: 2, passed: 2, failed: 0, pending: 0, neutral: 0, state: 'success' },
  reviewDecision: 'APPROVED'
}

const gitlabReview: HostedReviewInfo & { provider: 'gitlab' } = {
  provider: 'gitlab',
  number: 77,
  title: 'Streamline pipeline log parsing for worker jobs',
  state: 'open',
  url: 'https://gitlab.example.com/sample-group/sample-repo/-/merge_requests/77',
  status: 'failure',
  checksSummary: { total: 3, passed: 2, failed: 1, pending: 0, neutral: 0, state: 'failure' },
  updatedAt: '2026-01-05T09:05:00Z',
  mergeable: 'MERGEABLE',
  baseRefName: 'main'
}

const gitlabPipelineCheck: PRCheckDetail = {
  name: 'Pipeline #90412',
  status: 'completed',
  conclusion: 'failure',
  url: 'https://gitlab.example.com/sample-group/sample-repo/-/pipelines/90412'
}

const gitlabJobs: PRCheckDetail[] = [
  makeCheck('test:unit', 'failure', 501, { gitlabJobId: 501, checkRunId: undefined }),
  makeCheck('lint', 'success', 502, { gitlabJobId: 502, checkRunId: undefined }),
  makeCheck('build', 'success', 503, { gitlabJobId: 503, checkRunId: undefined })
]

const clickTestId = (id: string) => async (frame: HTMLElement) => {
  frame.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)?.click()
}

const makeFixture = (
  modelArgs: Parameters<typeof makeModel>[0],
  interact?: ReturnType<typeof clickTestId>
) => defineFixture({ width: 1200, render: () => renderTab(makeModel(modelArgs)), interact })

export const failing = makeFixture({
  review: failingReview,
  checks: BASE_CHECKS,
  pr: makePR(failingReview)
})
export const running = makeFixture({
  review: runningReview,
  checks: BASE_CHECKS.slice(1),
  pr: makePR(runningReview)
})
export const conflicts = makeFixture({
  review: conflictsReview,
  checks: BASE_CHECKS.slice(2),
  pr: makePR(conflictsReview, true),
  activeConflictReview: conflictsReview
})
export const merged = makeFixture({
  review: mergedReview,
  checks: BASE_CHECKS.slice(2),
  pr: makePR(mergedReview, true)
})
export const checksPopover = makeFixture(
  { review: failingReview, checks: BASE_CHECKS, pr: makePR(failingReview) },
  clickTestId('pr-tab-checks-trigger')
)
export const branchPopover = makeFixture(
  {
    review: conflictsReview,
    checks: BASE_CHECKS.slice(2),
    pr: makePR(conflictsReview, true),
    activeConflictReview: conflictsReview
  },
  clickTestId('pr-tab-branch-trigger')
)
export const statusPopover = makeFixture(
  { review: failingReview, checks: BASE_CHECKS, pr: makePR(failingReview) },
  clickTestId('pr-tab-status-trigger')
)
export const gitlabMR = makeFixture(
  {
    review: gitlabReview,
    checks: gitlabJobs,
    gitLabPipelineCheck: gitlabPipelineCheck,
    activeGitLabReview: gitlabReview
  },
  clickTestId('pr-tab-checks-trigger')
)
