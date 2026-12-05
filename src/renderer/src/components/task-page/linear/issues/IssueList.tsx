import { useState } from 'react'
import type { TaskPageComposerActionsModel } from '../../use-task-page-composer-actions'
import { TaskPageLinearIssueToolbar } from './IssueToolbar'
import { useTranslate } from '@/i18n/use-translate'
import { TaskPageLinearIssueBoard } from './IssueBoard'
import { LinearCollectionNotice } from '@/components/task-page/linear/projects/linear-project-view-surfaces'
import { PaginationBar } from '../../PaginationBar'
import { matchesLinearStagePreset, type LinearStagePreset } from './task-page-linear-issue-grouping'
export function TaskPageLinearIssueList({
  model
}: {
  model: TaskPageComposerActionsModel
}): React.JSX.Element | null {
  const t = useTranslate()
  const [stagePreset, setStagePreset] = useState<LinearStagePreset>('all')
  const [showEmptyColumns, setShowEmptyColumns] = useState(false)
  const {
    linearMode,
    linearIssues,
    orderedLinearIssues,
    pagedLinearIssues,
    activeLinearIssueContextLabel,
    linearViewMode,
    linearGroupBy,
    selectedLinearProject,
    linearProjectTab,
    linearProjectIssuesResult,
    selectedLinearCustomView,
    linearCustomViewIssuesResult,
    activeLinearIssueLoading,
    activeLinearIssueLoadingTargetPage,
    linearIssueTotalPages,
    visibleLinearIssuePage,
    showLinearIssuePagination,
    handleLinearIssuePageChange,
    showLinearEmptyFilteredLoadMore,
    handleLinearEmptyFilteredLoadMore,
    effectiveLinearDisplayProperties,
    linearIssueGridStyle
  } = model
  const effectiveStagePreset: LinearStagePreset =
    !activeLinearIssueContextLabel && linearMode === 'issues' ? stagePreset : 'all'
  const baseIssuesForCount = linearViewMode === 'board' ? orderedLinearIssues : pagedLinearIssues
  const stageFilteredCount =
    effectiveStagePreset === 'all'
      ? baseIssuesForCount.length
      : baseIssuesForCount.filter((issue) =>
          matchesLinearStagePreset(issue.state.type, effectiveStagePreset)
        ).length
  const showPaginationBar = showLinearIssuePagination && linearViewMode !== 'board'
  return (
    <div className="flex min-h-0 max-h-full flex-col overflow-hidden bg-editor-surface">
      <TaskPageLinearIssueToolbar
        model={model}
        stagePreset={effectiveStagePreset}
        onStagePresetChange={setStagePreset}
        displayedCount={stageFilteredCount}
        showEmptyColumns={showEmptyColumns}
        onToggleShowEmptyColumns={() => setShowEmptyColumns((prev) => !prev)}
      />

      {linearViewMode === 'list' && linearGroupBy === 'none' ? (
        <div
          className="grid h-8 flex-none items-center gap-3 border-b border-border/50 bg-muted/25 px-(--rail-page-gutter) text-2xs font-medium uppercase tracking-[0.08em] text-muted-foreground max-lg:!hidden lg:grid-cols-[var(--linear-grid-template)] [&>span]:min-w-0 [&>span]:truncate"
          style={linearIssueGridStyle}
        >
          <span>{t('auto.components.TaskPage.37e7ee311e', 'Key')}</span>
          <span>{t('auto.components.TaskPage.b1eaa18ace', 'Issue')}</span>
          {effectiveLinearDisplayProperties.has('labels') ? (
            <span>{t('auto.components.TaskPage.d0ca4aa1d0', 'Labels')}</span>
          ) : null}
          {effectiveLinearDisplayProperties.has('team') ? (
            <span>{t('auto.components.TaskPage.a98cbe7664', 'Team')}</span>
          ) : null}
          {effectiveLinearDisplayProperties.has('state') ? (
            <span>{t('auto.components.TaskPage.154b0fa623', 'Status')}</span>
          ) : null}
          {effectiveLinearDisplayProperties.has('assignee') ? (
            <span className="text-center">
              {t('auto.components.TaskPage.d2a876ca53', 'Assignee')}
            </span>
          ) : null}
          {effectiveLinearDisplayProperties.has('updated') ? (
            <span>{t('auto.components.TaskPage.f362667d55', 'Updated')}</span>
          ) : null}
          <span>{t('auto.components.TaskPage.linearWorktreesColumn', 'Workspaces')}</span>
        </div>
      ) : null}

      <TaskPageLinearIssueBoard
        model={model}
        stagePreset={effectiveStagePreset}
        stageFilteredCount={stageFilteredCount}
        onResetStagePreset={() => setStagePreset('all')}
        showEmptyColumns={showEmptyColumns}
      />
      {selectedLinearProject && linearProjectTab === 'issues' ? (
        <>
          <LinearCollectionNotice
            hasMore={showLinearEmptyFilteredLoadMore}
            count={linearProjectIssuesResult.items.length}
            kind="projectIssues"
            onLoadMore={handleLinearEmptyFilteredLoadMore}
            loading={activeLinearIssueLoading}
            loadMoreLabel={t('taskProviders.linear.fetchMore', 'Fetch more')}
          />
          {showPaginationBar ? (
            <div className="flex-none border-t border-border/50 bg-muted/50">
              <PaginationBar
                currentPage={visibleLinearIssuePage}
                totalPages={linearIssueTotalPages}
                loadingTarget={activeLinearIssueLoadingTargetPage}
                onPageChange={handleLinearIssuePageChange}
              />
            </div>
          ) : null}
        </>
      ) : selectedLinearCustomView?.model === 'issue' ? (
        <>
          <LinearCollectionNotice
            hasMore={showLinearEmptyFilteredLoadMore}
            count={linearCustomViewIssuesResult.items.length}
            kind="viewIssues"
            onLoadMore={handleLinearEmptyFilteredLoadMore}
            loading={activeLinearIssueLoading}
            loadMoreLabel={t('taskProviders.linear.fetchMore', 'Fetch more')}
          />
          {showPaginationBar ? (
            <div className="flex-none border-t border-border/50 bg-muted/50">
              <PaginationBar
                currentPage={visibleLinearIssuePage}
                totalPages={linearIssueTotalPages}
                loadingTarget={activeLinearIssueLoadingTargetPage}
                onPageChange={handleLinearIssuePageChange}
              />
            </div>
          ) : null}
        </>
      ) : (
        <>
          <LinearCollectionNotice
            hasMore={showLinearEmptyFilteredLoadMore}
            count={linearIssues.length}
            kind="issues"
            onLoadMore={handleLinearEmptyFilteredLoadMore}
            loading={activeLinearIssueLoading}
            loadMoreLabel={t('taskProviders.linear.fetchMore', 'Fetch more')}
          />
          {showPaginationBar ? (
            <div className="flex-none border-t border-border/50 bg-muted/50">
              <PaginationBar
                currentPage={visibleLinearIssuePage}
                totalPages={linearIssueTotalPages}
                loadingTarget={activeLinearIssueLoadingTargetPage}
                onPageChange={handleLinearIssuePageChange}
              />
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}
