import { SourceControlBranchPicker } from '../branches/SourceControlBranchPicker'
import { BulkActionBar } from '../commit/bulk-action-bar'
import { SourceControlHeaderToolbar } from './header-toolbar'
import { SourceControlNotesShelf } from '../notes/notes-shelf'
import { SourceControlPanelContent } from './panel-content'
import { SourceControlPanelDialogs } from './panel-dialogs'
import { SourceControlChangeScopeBar } from './change-scope-bar'
import { GitGraphOpenButton, useGitGraphSupport } from '../sync/git-graph-open-button'
import type { SourceControlRowOpenEvent } from '../listing/split-open'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { openGitGraph } from '@/lib/source-control/graph/git-graph-tab'
import {
  openPullRequestTab,
  type PullRequestTabFocusTarget
} from '@/lib/source-control/review/pull-request-tab'
import {
  consumePendingPullRequestTabFixChecks,
  requestPullRequestTabFixChecks
} from '@/lib/source-control/review/pull-request-tab-fix-handoff'
import { SourceControlPRSummary } from '../review/pr-summary'
import type { SourceControlPanelReadyProps } from './panel-props'
import { cn } from '@/lib/class-names'
import {
  SourceControlHeaderOverflowMenu,
  type SourceControlPanelActions
} from './header-overflow-menu'
import { useSourceControlScope } from './worktree-scope'
import { SourceControlViewModeToggle } from './view-mode-toggle'
import { SourceControlOperationRow } from './panel-operation-row'
import { TaskFolderUnifiedSourceControl } from './TaskFolderUnifiedSourceControl'
import { useTaskFolderSourceControlRoute } from './use-task-folder-source-control-route'
import { ProjectSecretsMissingBanner } from './ProjectSecretsMissingBanner'

export function SourceControlPanelReady(props: SourceControlPanelReadyProps) {
  const { currentWorktreeId, model, worktreePath } = props
  const {
    activeWorktreeId,
    branchLineTotal,
    branchSummary,
    bulkStagePaths,
    bulkUnstagePaths,
    clearSelection,
    compareBaseRef,
    deleteDiffComment,
    diffCommentCount,
    diffCommentsCopied,
    diffCommentsExpanded,
    diffCommentsForActive,
    filterExpanded,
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
    sourceControlAiActionsVisible,
    sourceControlViewMode,
    suppressedGitHubPRState,
    visibleCreatePrHeaderAction
  } = model
  // One probe per panel: the header Graph button and the scope menu's Graph item share it.
  const graphSupport = useGitGraphSupport(currentWorktreeId, isGitHistoryVisible)
  // A folder card's header owns filter, Graph and overflow; the selected panel's file-list header does.
  const scope = useSourceControlScope()
  const embedded = scope !== null
  // A folder card's Graph opens in the folder workspace that shows the card.
  const placementWorkspaceId = scope?.placementWorkspaceId
  const { activeWorktree } = props
  const taskFolderRoute = useTaskFolderSourceControlRoute(
    activeWorktree.taskFolderRoot && (activeWorktree.taskFolderMembers?.length ?? 0) > 1
      ? { worktreeId: activeWorktree.id, hostId: activeWorktree.hostId }
      : null
  )
  const openGraph = (event?: SourceControlRowOpenEvent): void => {
    void openGitGraph(
      currentWorktreeId,
      () => resolveSplitTargetGroupId(event),
      placementWorkspaceId
    )
  }
  const openPRTab = (
    event?: SourceControlRowOpenEvent,
    focus?: PullRequestTabFocusTarget
  ): void => {
    if (focus !== 'checks') {
      consumePendingPullRequestTabFixChecks(currentWorktreeId)
    }
    void openPullRequestTab(currentWorktreeId, {
      focus,
      resolveTargetGroupId: () => resolveSplitTargetGroupId(event),
      placementWorkspaceId
    }).then((opened) => {
      if (!opened) {
        if (focus === 'checks') {
          consumePendingPullRequestTabFixChecks(currentWorktreeId)
        }
        if (scope) {
          openHostedReviewInChecks()
        } else {
          toast.info(
            translate(
              'pullRequestTab.updateHost',
              'Update Orca on the remote host to open the Pull Request tab.'
            )
          )
        }
      }
    })
  }
  const handleFixPRChecks = (event?: SourceControlRowOpenEvent): void => {
    requestPullRequestTabFixChecks(currentWorktreeId)
    openPRTab(event, 'checks')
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
          model.scope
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

        {hostedReview ? (
          <SourceControlPRSummary
            review={hostedReview}
            worktreeId={currentWorktreeId}
            repo={model.activeRepo}
            showAiActions={sourceControlAiActionsVisible}
            onOpenPRTab={(event) => openPRTab(event)}
            onFixChecks={handleFixPRChecks}
          />
        ) : null}

        {activeWorktreeId && worktreePath && diffCommentCount > 0 && (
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
        )}

        <div
          ref={setFileListScrollElement}
          className={cn(
            // Focused controls after the sticky file-list header scroll clear of it. Sections stay
            // direct children: the virtualized lists re-measure their offset from scroller children.
            'relative flex flex-1 flex-col overflow-auto scrollbar-sleek pt-1 [&>[data-file-list-header]~*_*]:scroll-mt-[38px]',
            // Scroll anchoring would re-anchor to a vanished result row and move the stuck filter input.
            !embedded && (filterExpanded || filterQuery.trim()) && '[overflow-anchor:none]'
          )}
          style={{ paddingBottom: selectedKeys.size > 0 ? 50 : undefined }}
        >
          <ProjectSecretsMissingBanner
            repoId={props.activeWorktree.repoId}
            projectId={props.activeWorktree.projectId}
            hostId={props.activeWorktree.hostId}
          />
          {taskFolderRoute && props.activeWorktree.taskFolderRoot ? (
            <TaskFolderUnifiedSourceControl
              key={props.activeWorktree.id}
              route={taskFolderRoute}
              taskFolderRoot={props.activeWorktree.taskFolderRoot}
              members={props.activeWorktree.taskFolderMembers ?? []}
              anchorCheckoutPath={worktreePath}
              anchorContent={
                <SourceControlPanelContent {...props} fileListHeader={fileListHeader} />
              }
            />
          ) : (
            <SourceControlPanelContent {...props} fileListHeader={fileListHeader} />
          )}
        </div>

        {selectedKeys.size > 0 && (
          <BulkActionBar
            selectedCount={selectedKeys.size}
            stageableCount={bulkStagePaths.length}
            unstageableCount={bulkUnstagePaths.length}
            onStage={handleBulkStage}
            onUnstage={handleBulkUnstage}
            onClear={clearSelection}
            isExecuting={isExecutingBulk}
          />
        )}
      </div>

      <SourceControlPanelDialogs {...props} />
    </>
  )
}
