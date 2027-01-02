import { SourceControlBranchPicker } from '../branches/SourceControlBranchPicker'
import { BulkActionBar } from '../commit/bulk-action-bar'
import {
  shouldShowSourceControlCompareUnavailableCard,
  SourceControlHeaderToolbar
} from './header-toolbar'
import { SourceControlNotesShelf } from '../notes/notes-shelf'
import { SourceControlPanelContent } from './panel-content'
import { SourceControlPanelDialogs } from './panel-dialogs'
import { SourceControlChangeScopeBar } from './change-scope-bar'
import { GitGraphOpenButton, useGitGraphSupport } from '../sync/git-graph-open-button'
import type { SourceControlRowOpenEvent } from '../listing/split-open'
import { openGitGraph } from '@/lib/source-control/graph/git-graph-tab'
import type { SourceControlPanelReadyProps } from './panel-props'
import { cn } from '@/lib/class-names'
import { PullRequestTargetRow } from '../../hosted-review/creation/PullRequestTargetRow'
import {
  SourceControlHeaderOverflowMenu,
  type SourceControlPanelActions
} from './header-overflow-menu'
import { isEmbeddedSourceControlCard, useSourceControlScope } from './worktree-scope'
import { SourceControlViewModeToggle } from './view-mode-toggle'
import { SourceControlOperationRow } from './panel-operation-row'
import { ProjectSecretsMissingBanner } from './ProjectSecretsMissingBanner'
import { Collapse } from '@/components/ui/collapse'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { canUnstageStatusEntry } from '#shared/source-control/listing/source-control-entry-actions'

export function SourceControlPanelReady(props: SourceControlPanelReadyProps) {
  const { currentWorktreeId, model, worktreePath } = props
  const {
    activeWorktreeId,
    branchLineTotal,
    branchSummary,
    bulkStagePaths,
    clearSelection,
    compareBaseRef,
    deleteDiffComment,
    diffCommentCount,
    diffCommentsCopied,
    diffCommentsExpanded,
    diffCommentsForActive,
    filterExpanded,
    flatEntriesByKey,
    filterQuery,
    gitIdentityDisplay,
    handleBulkStage,
    handleBulkUnstage,
    handleCopyDiffComments,
    handleCreatePrHeaderClick,
    handleOpenComment,
    handleRelinkSuppressedGitHubPR,
    handleSourceControlKeyDown,
    handleToggleSourceControlViewMode,
    hostedReview,
    isExecutingBulk,
    openHostedReviewInChecks,
    isGitHistoryVisible,
    refreshBranchCompare,
    resolveSplitTargetGroupId,
    selectedKeys,
    setBaseRefDialogOpen,
    setDiffCommentsExpanded,
    setFileListScrollElement,
    setFilterExpanded,
    setFilterQuery,
    setPendingDiffCommentsClear,
    setSourceControlRoot,
    settings,
    sourceControlViewMode,
    suppressedGitHubPRState,
    visibleCreatePrHeaderAction
  } = model
  // Why: a staged rename unstages two paths but is one selected file; count rows, as Stage does.
  let unstageableCount = 0
  for (const key of selectedKeys) {
    const row = flatEntriesByKey.get(key)
    if (row && canUnstageStatusEntry(row.entry)) {
      unstageableCount += 1
    }
  }
  // One probe per panel: the header Graph button and the scope menu's Graph item share it.
  const scope = useSourceControlScope()
  const graphSupport = useGitGraphSupport(
    currentWorktreeId,
    isGitHistoryVisible,
    scope?.executionHostId
  )
  // A folder card's header owns filter, Graph and overflow; a full panel's file-list header does.
  const embedded = isEmbeddedSourceControlCard(scope)
  // A scoped panel's Graph opens in the workspace that shows it.
  const placementWorkspaceId = scope?.placementWorkspaceId
  const openGraph = (event?: SourceControlRowOpenEvent): void => {
    void openGitGraph(
      currentWorktreeId,
      () => resolveSplitTargetGroupId(event),
      placementWorkspaceId,
      scope?.executionHostId
    )
  }
  const panelActions: SourceControlPanelActions = {
    sourceControlViewMode,
    viewModeToggleDisabled: settings === null,
    onToggleViewMode: handleToggleSourceControlViewMode,
    onChangeBaseRef: () => setBaseRefDialogOpen(true),
    onRefreshBranchCompare: () => void refreshBranchCompare(),
    branchCompareRefreshDisabled: !branchSummary || branchSummary.status === 'loading',
    diffCommentCount,
    onExpandNotes: () => setDiffCommentsExpanded(true),
    onOpenGitGraph: isGitHistoryVisible ? () => openGraph() : undefined,
    gitGraphDisabled: graphSupport.support !== true
  }
  const filter = {
    filterQuery,
    filterExpanded,
    onFilterQueryChange: setFilterQuery,
    onFilterExpandedChange: setFilterExpanded
  }

  // Sits under the commit composer, so it renders inside the scrolling content.
  const fileListHeader = isGitHistoryVisible ? (
    <SourceControlChangeScopeBar
      {...props}
      graphSupported={graphSupport.support === true}
      filter={embedded ? null : filter}
      overflowMenu={
        embedded ? null : (
          <>
            <SourceControlViewModeToggle panelActions={panelActions} className="size-5" />
            <SourceControlHeaderOverflowMenu
              panelActions={panelActions}
              triggerClassName="size-5"
            />
          </>
        )
      }
    />
  ) : null

  return (
    <>
      <div
        ref={setSourceControlRoot}
        className={
          embedded
            ? 'relative flex flex-col overflow-hidden'
            : 'relative flex h-full flex-col overflow-hidden'
        }
        onKeyDown={handleSourceControlKeyDown}
      >
        <SourceControlHeaderToolbar
          headControl={
            gitIdentityDisplay?.kind === 'branch' ? (
              <SourceControlBranchPicker model={model} />
            ) : undefined
          }
          {...filter}
          visibleCreatePrHeaderAction={visibleCreatePrHeaderAction}
          hostedReview={hostedReview}
          onCreatePrHeaderClick={handleCreatePrHeaderClick}
          onOpenHostedReviewInChecks={openHostedReviewInChecks}
          suppressedGitHubPRNumber={
            suppressedGitHubPRState?.status === 'matched' ? suppressedGitHubPRState.number : null
          }
          onRelinkSuppressedGitHubPR={handleRelinkSuppressedGitHubPR}
          panelActions={panelActions}
          onRefreshBranchCompare={panelActions.onRefreshBranchCompare}
          branchSummary={branchSummary}
          branchLineTotal={branchLineTotal}
          compareBaseRef={compareBaseRef}
          headDisplay={gitIdentityDisplay}
          operationRow={
            model.conflictOperation === 'unknown' ? null : (
              <SourceControlOperationRow model={model} worktreeId={currentWorktreeId} />
            )
          }
          compareFailureShownBelow={
            model.changeScope.kind === 'all' &&
            shouldShowSourceControlCompareUnavailableCard(
              branchSummary,
              model.hasUncommittedEntries,
              model.branchEntries.length > 0,
              Boolean(model.normalizedFilter)
            )
          }
          graphControl={
            isGitHistoryVisible ? (
              <GitGraphOpenButton
                worktreeId={currentWorktreeId}
                support={graphSupport}
                onOpen={openGraph}
              />
            ) : null
          }
          toolsInFileListHeader={isGitHistoryVisible}
        />
        {!/^(open|draft)$/.test(hostedReview?.state ?? '') && visibleCreatePrHeaderAction ? (
          <PullRequestTargetRow
            repo={props.activeRepo}
            fork={model.hostedReviewCreation?.fork}
            disabled={
              model.isCreatingPr || model.isCreatePrIntentInFlight || model.reviewForm.generating
            }
            className="px-3 pb-1"
          />
        ) : null}

        <Collapse
          open={Boolean(activeWorktreeId && worktreePath && diffCommentCount > 0)}
          className="shrink-0"
        >
          {activeWorktreeId && worktreePath && diffCommentCount > 0 ? (
            <SourceControlNotesShelf
              activeWorktreeId={activeWorktreeId}
              diffCommentsForActive={diffCommentsForActive}
              diffCommentCount={diffCommentCount}
              diffCommentsExpanded={diffCommentsExpanded}
              setDiffCommentsExpanded={setDiffCommentsExpanded}
              diffCommentsCopied={diffCommentsCopied}
              handleCopyDiffComments={handleCopyDiffComments}
              setPendingDiffCommentsClear={setPendingDiffCommentsClear}
              deleteDiffComment={deleteDiffComment}
              handleOpenComment={handleOpenComment}
            />
          ) : null}
        </Collapse>

        <div
          ref={setFileListScrollElement}
          className={cn(
            // Focused controls after the sticky file-list header scroll clear of it. Sections stay
            // direct children: the virtualized lists re-measure their offset from scroller children.
            'relative flex flex-1 flex-col overflow-auto scrollbar-sleek scrollbar-sleek-contained pt-1 [&>[data-file-list-header]~*_*]:scroll-mt-[38px]',
            // Scroll anchoring would re-anchor to a vanished result row and move the stuck filter input.
            !embedded && (filterExpanded || filterQuery.trim()) && '[overflow-anchor:none]'
          )}
        >
          <ProjectSecretsMissingBanner
            key={`${props.activeWorktree.hostId ?? LOCAL_EXECUTION_HOST_ID}:${props.activeWorktree.projectId ?? props.activeWorktree.repoId}`}
            repoId={props.activeWorktree.repoId}
            projectId={props.activeWorktree.projectId}
            hostId={props.activeWorktree.hostId}
          />
          <SourceControlPanelContent {...props} fileListHeader={fileListHeader} />
        </div>

        <Collapse open={selectedKeys.size > 0} className="shrink-0">
          <BulkActionBar
            selectedCount={selectedKeys.size}
            stageableCount={bulkStagePaths.length}
            unstageableCount={unstageableCount}
            onStage={handleBulkStage}
            onUnstage={handleBulkUnstage}
            onClear={clearSelection}
            isExecuting={isExecutingBulk}
          />
        </Collapse>
      </div>

      <SourceControlPanelDialogs {...props} />
    </>
  )
}
