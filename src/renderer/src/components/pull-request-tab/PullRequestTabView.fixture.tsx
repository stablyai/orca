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
import { makeFixtureGitHubDetails, SAMPLE_STACK } from './PullRequestTabView.fixture-data'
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
  comment: 'Sync worker floods the API after an outage',
  linkedIssue: null,
  linkedLinearIssue: 'SAMPLE-112',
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

const makeComment = (
  id: number,
  author: string,
  body: string,
  createdAt: string,
  extra?: Partial<PRComment>
): PRComment => ({
  id,
  author,
  authorAvatarUrl: '',
  body,
  createdAt,
  url: `https://example.com/sample-org/sample-repo/pull/482#c-${id}`,
  ...extra
})

const SAMPLE_COMMENTS: PRComment[] = [
  makeComment(
    1,
    'review-bot[bot]',
    'No blocking issues. One suggestion on `backoff.ts` to cap jitter at 30s.',
    '2026-01-05T08:00:00Z',
    { isBot: true }
  ),
  makeComment(
    2,
    'rev-one',
    'Should the delay reset after a successful push? Otherwise the next outage starts at the cap.',
    '2026-01-05T08:20:00Z',
    { path: 'src/sync/worker.ts', line: 48, threadId: 'thread-1', isResolved: false }
  ),
  makeComment(
    3,
    'sample-author',
    'Yes. Reset in the success branch, pushed in `e4f8a31`.',
    '2026-01-05T08:48:00Z',
    { path: 'src/sync/worker.ts', line: 48, threadId: 'thread-1', isResolved: false }
  )
]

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
            ...check,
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
            jobs: []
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
  interact?: ReturnType<typeof clickTestId>,
  width = 1200
) =>
  defineFixture({
    width,
    render: () => (
      <ConfirmationDialogProvider>
        <div className="h-[820px] w-full bg-background text-foreground">
          <PullRequestTabView
            model={makeModel(modelArgs)}
            refreshError={null}
            coldChecks={false}
            coldComments={false}
            commentsError={null}
            githubDetailsOverride={
              modelArgs.review.provider === 'github'
                ? makeFixtureGitHubDetails(modelArgs.review)
                : null
            }
          />
        </div>
      </ConfirmationDialogProvider>
    ),
    interact
  })

const failingArgs: Parameters<typeof makeModel>[0] = {
  review: failingReview,
  checks: BASE_CHECKS,
  pr: makePR(failingReview)
}
const runningArgs: Parameters<typeof makeModel>[0] = {
  review: runningReview,
  checks: BASE_CHECKS.slice(1),
  pr: makePR(runningReview)
}
const conflictsArgs: Parameters<typeof makeModel>[0] = {
  review: conflictsReview,
  checks: BASE_CHECKS.slice(2),
  pr: makePR(conflictsReview, true),
  activeConflictReview: conflictsReview
}
const mergedArgs: Parameters<typeof makeModel>[0] = {
  review: mergedReview,
  checks: BASE_CHECKS.slice(2),
  pr: makePR(mergedReview, true)
}
const stackedArgs: Parameters<typeof makeModel>[0] = {
  review: failingReview,
  checks: BASE_CHECKS,
  pr: makePR(failingReview, true)
}

export const failing = makeFixture(failingArgs)
export const running = makeFixture(runningArgs)
export const conflicts = makeFixture(conflictsArgs)
export const merged = makeFixture(mergedArgs)
export const checksPopover = makeFixture(failingArgs, clickTestId('pr-tab-checks-trigger'))
export const branchPopover = makeFixture(conflictsArgs, clickTestId('pr-tab-branch-trigger'))
export const statusPopover = makeFixture(failingArgs, clickTestId('pr-tab-status-trigger'))
export const gitlabMR = makeFixture(
  {
    review: gitlabReview,
    checks: gitlabJobs,
    gitLabPipelineCheck: gitlabPipelineCheck,
    activeGitLabReview: gitlabReview
  },
  clickTestId('pr-tab-checks-trigger')
)

export const narrow640Failing = makeFixture(failingArgs, undefined, 640)
export const narrow640Running = makeFixture(runningArgs, undefined, 640)
export const narrow640Conflicts = makeFixture(conflictsArgs, undefined, 640)
export const narrow640Merged = makeFixture(mergedArgs, undefined, 640)
export const narrow640Stacked = makeFixture(stackedArgs, undefined, 640)
export const narrow640StatusPopover = makeFixture(
  conflictsArgs,
  clickTestId('pr-tab-narrow-status-trigger'),
  640
)
export const narrow640StatusStackedPopover = makeFixture(
  stackedArgs,
  clickTestId('pr-tab-narrow-status-trigger'),
  640
)
export const narrow640ReviewersPopover = makeFixture(
  failingArgs,
  clickTestId('pr-tab-narrow-reviewers-trigger'),
  640
)
export const narrow640ChecksPopover = makeFixture(
  failingArgs,
  clickTestId('pr-tab-narrow-checks-trigger'),
  640
)

export const wide900Failing = makeFixture(failingArgs, undefined, 900)
export const wide900Running = makeFixture(runningArgs, undefined, 900)
export const wide900Conflicts = makeFixture(conflictsArgs, undefined, 900)
export const wide900Merged = makeFixture(mergedArgs, undefined, 900)
export const wide900Stacked = makeFixture(stackedArgs, undefined, 900)
export const wide900StatusPopover = makeFixture(
  failingArgs,
  clickTestId('pr-tab-status-trigger'),
  900
)
export const wide900ChecksPopover = makeFixture(
  failingArgs,
  clickTestId('pr-tab-checks-trigger'),
  900
)
export const wide900BranchPopover = makeFixture(
  conflictsArgs,
  clickTestId('pr-tab-branch-trigger'),
  900
)
