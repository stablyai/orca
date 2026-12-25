// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ChecksPanelActiveContentModel } from './active-content-props'
import { ChecksPanelActiveContent } from './active-content'

const noop = (): void => {}

function titleEditModel(): ChecksPanelActiveContentModel {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rendered title editor reads only these fields; the rest of the panel model is unused.
  return {
    activeConflictReview: null,
    activeGitLabReview: null,
    activeReview: {
      provider: 'github',
      number: 42,
      title: 'Fix the thing',
      state: 'open',
      url: 'https://github.com/o/r/pull/42',
      status: 'success',
      updatedAt: '',
      mergeable: 'MERGEABLE'
    },
    activeSourceControlLaunchPlatform: 'linux',
    activeWorktree: null,
    activeWorktreeId: 'worktree-1',
    agentComposerState: null,
    aiActionDisabledReason: null,
    fixChecksDisabledReason: null,
    canTargetPRComments: false,
    canUnlinkReview: true,
    checks: [],
    checksError: null,
    checksLoaded: true,
    checksLoading: false,
    claimedCommentResolutionRef: { current: null },
    commentResolutionLaunchAcceptedRef: { current: false },
    comments: [],
    commentsLoaded: true,
    commentsDisabledReason: null,
    commentsLoading: false,
    commentsSelectionClearRequest: null,
    conflictDetailsRefreshing: false,
    detachedHeadDisplay: null,
    editingTitle: true,
    getGitLabProjectRef: () => null,
    gitLabPipelineCheck: null,
    handleAddPRComment: noop,
    handleCancelEdit: noop,
    handleDeleteComment: noop,
    handleEditComment: noop,
    handleFixChecksWithAI: noop,
    handleLinkAnotherReview: noop,
    handleLoadCheckDetails: noop,
    handleOpenPR: noop,
    handleOpenStackPR: noop,
    handleRefresh: noop,
    handleReplyToComment: noop,
    handleResolve: noop,
    handleResolveCommentsWithAI: noop,
    handleResolveConflictsWithAI: noop,
    handleSaveTitle: noop,
    handleSetReaction: noop,
    handleStartEdit: noop,
    handleTitleKeyDown: noop,
    handleUnlinkReview: noop,
    isFixingChecksWithAI: false,
    isRefreshing: false,
    isResolvingConflictsWithAI: false,
    manualRefreshError: null,
    pendingCommentResolutionRef: { current: null },
    pr: null,
    refreshHostedReviewAfterMutation: noop,
    repo: null,
    resolveCommentsWithAIDisabledReason: null,
    saveLaunchActionDefault: noop,
    setAgentComposerState: noop,
    setChecksPanelContentRef: noop,
    settings: null,
    sourceControlAiActionsVisible: false,
    stateRequestKey: 'review:42',
    titleDraft: 'Fix the thing',
    titleInputRef: { current: null },
    titleSaving: false,
    setTitleDraft: vi.fn()
  } as unknown as ChecksPanelActiveContentModel
}

afterEach(cleanup)

describe('ChecksPanelActiveContent title editor', () => {
  it('exposes an accessible name for the inline review title input', () => {
    render(
      <TooltipProvider>
        <ChecksPanelActiveContent
          model={titleEditModel()}
          refreshError={null}
          coldChecks={false}
          coldComments={false}
          commentsError={null}
        />
      </TooltipProvider>
    )

    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveProperty('value', 'Fix the thing')
  })
})
