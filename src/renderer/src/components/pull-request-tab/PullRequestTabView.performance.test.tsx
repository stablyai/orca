// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { ChecksPanelActiveContentModel } from '../right-sidebar/checks-panel/presentation/active-content-props'
import type { HostedReviewInfo } from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { workItemDetailsCache } from '../github-item-dialog/load-item-details/work-item-details-cache'

const { workItemDetailsMock } = vi.hoisted(() => ({
  workItemDetailsMock: vi.fn()
}))

vi.mock('@/lib/work-items/github/github-work-item-source-lookup', () => ({
  lookupGitHubWorkItemDetailsForSource: workItemDetailsMock
}))
vi.mock('@/components/right-sidebar/hosted-review/provider-actions/HostedReviewActions', () => ({
  default: () => null
}))
vi.mock('@/components/right-sidebar/source-control/ai/SourceControlAgentActionDialog', () => ({
  SourceControlAgentActionDialog: () => null
}))
vi.mock('./PullRequestTabActivity', () => ({ PullRequestTabActivity: () => null }))
vi.mock('./PullRequestTabNarrowBadges', () => ({ PullRequestTabNarrowBadges: () => null }))
vi.mock('./PullRequestTabSideColumn', () => ({ PullRequestTabSideColumn: () => null }))

import { PullRequestTabView } from './PullRequestTabView'

const REPO = {
  id: 'perf-repo-1',
  path: '/tmp/perf-repo-1',
  displayName: 'perf-repo-1',
  badgeColor: '#6366f1',
  addedAt: 1_700_000_000_000,
  kind: 'git' as const
}

function makeModel(review: HostedReviewInfo): ChecksPanelActiveContentModel {
  const noop = () => {}
  const noopAsync = async () => {}
  return {
    activeConnectionId: null,
    activeSourceControlLaunchPlatform: 'linux',
    activeWorktree: {
      id: 'wt-1',
      repoId: REPO.id,
      path: `${REPO.path}/wt-1`,
      head: 'abc123',
      branch: 'refs/heads/feat/test',
      isBare: false,
      isMainWorktree: false,
      displayName: 'feat-test',
      comment: '',
      linkedIssue: null,
      linkedLinearIssue: null,
      linkedPR: 482,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1_700_000_000_000
    },
    activeWorktreeId: 'wt-1',
    agentComposerState: null,
    checks: [],
    checksError: null,
    checksLoaded: true,
    checksLoading: false,
    claimedCommentResolutionRef: { current: null },
    commentResolutionLaunchAcceptedRef: { current: false },
    comments: [],
    commentsLoaded: true,
    commentsLoading: false,
    commentsSelectionClearRequest: null,
    conflictDetailsRefreshing: false,
    detachedHeadDisplay: null,
    editingTitle: false,
    gitLabPipelineCheck: null,
    isFixingChecksWithAI: false,
    isRefreshing: false,
    isResolvingConflictsWithAI: false,
    pendingCommentResolutionRef: { current: null },
    repo: REPO,
    saveLaunchActionDefault: noopAsync,
    setAgentComposerState: noop,
    settings: getDefaultSettings('/tmp/home'),
    titleDraft: review.title,
    titleInputRef: { current: null },
    titleSaving: false,
    setTitleDraft: noop,
    activeConflictReview: null,
    activeGitLabReview: null,
    activeReview: review,
    linkedGitLabMR: null,
    pr: null,
    setChecksPanelContentRef: noop,
    canTargetPRComments: true,
    aiActionDisabledReason: undefined,
    fixChecksDisabledReason: undefined,
    commentsDisabledReason: undefined,
    resolveCommentsWithAIDisabledReason: undefined,
    handleResolve: async () => true,
    getGitLabProjectRef: () => null,
    handleLoadCheckDetails: async () => null,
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
    sourceControlAiActionsVisible: false,
    stateRequestKey: 'perf:github:482'
  }
}

const makeReview = (): HostedReviewInfo => ({
  provider: 'github',
  number: 482,
  title: 'Sample PR',
  state: 'open',
  url: 'https://github.com/sample-org/sample-repo/pull/482',
  status: 'success',
  updatedAt: '2026-01-05T09:00:00Z',
  baseRefName: 'main',
  headSha: 'abc123',
  mergeable: 'MERGEABLE'
})

describe('PullRequestTabView details fetch bounds', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    workItemDetailsCache.clear()
    useAppStore.setState({ repos: [REPO] })
    workItemDetailsMock.mockResolvedValue({
      item: {
        id: 'https://github.com/sample-org/sample-repo/pull/482',
        type: 'pr',
        number: 482,
        title: 'Sample PR',
        state: 'open',
        url: 'https://github.com/sample-org/sample-repo/pull/482',
        labels: [],
        updatedAt: '2026-01-05T09:00:00Z',
        author: 'alice'
      },
      body: 'Body',
      comments: [],
      checks: [],
      files: [],
      participants: []
    })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('skips GitHub details fetch while hidden (isVisible=false)', () => {
    render(
      <TooltipProvider>
        <PullRequestTabView
          model={makeModel(makeReview())}
          isVisible={false}
          refreshError={null}
          coldChecks={false}
          coldComments={false}
          commentsError={null}
        />
      </TooltipProvider>
    )
    expect(workItemDetailsMock).not.toHaveBeenCalled()
  })

  it('fetches GitHub details once across 20 idle re-renders with fresh activeReview wrappers over 10 minutes', async () => {
    const view = render(
      <TooltipProvider>
        <PullRequestTabView
          model={makeModel(makeReview())}
          isVisible={true}
          refreshError={null}
          coldChecks={false}
          coldComments={false}
          commentsError={null}
        />
      </TooltipProvider>
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(workItemDetailsMock).toHaveBeenCalledTimes(1)

    for (let i = 0; i < 20; i += 1) {
      await vi.advanceTimersByTimeAsync(30_000)
      view.rerender(
        <TooltipProvider>
          <PullRequestTabView
            model={makeModel(makeReview())}
            isVisible={true}
            refreshError={null}
            coldChecks={false}
            coldComments={false}
            commentsError={null}
          />
        </TooltipProvider>
      )
    }
    expect(workItemDetailsMock).toHaveBeenCalledTimes(1)
  })
})
