import type { TaskPageGroups } from '../../task-page-groups'
import { TaskPageLinearIssueToolbar } from './IssueToolbar'
import { useTranslate } from '@/i18n/use-translate'
import { TaskPageLinearIssueBoard, type TaskPageLinearIssueBoardGroups } from './IssueBoard'
import { LinearCollectionNotice } from '@/components/task-page/linear/projects/linear-project-view-surfaces'
import { PaginationBar } from '../../PaginationBar'
export type TaskPageLinearIssueListGroups = Pick<
  TaskPageGroups,
  'listOptions' | 'linearProject' | 'linearCustomViews'
> &
  TaskPageLinearIssueBoardGroups

export function TaskPageLinearIssueList({
  groups
}: {
  groups: TaskPageLinearIssueListGroups
}): React.JSX.Element | null {
  const t = useTranslate()
  const { linearIssues } = groups.linearIssueList
  const { selectedLinearProject, linearProjectTab, linearProjectIssuesResult } =
    groups.linearProject
  const { selectedLinearCustomView, linearCustomViewIssuesResult } = groups.linearCustomViews
  const { activeLinearIssueLoading, activeLinearIssueLoadingTargetPage } = groups.activeLinearList
  const {
    linearIssueTotalPages,
    visibleLinearIssuePage,
    showLinearIssuePagination,
    handleLinearIssuePageChange,
    showLinearEmptyFilteredLoadMore,
    handleLinearEmptyFilteredLoadMore
  } = groups.linearListPage
  return (
    <div className="flex min-h-0 max-h-full flex-col overflow-hidden bg-background">
      <TaskPageLinearIssueToolbar groups={groups} />

      <TaskPageLinearIssueBoard groups={groups} />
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
          {showLinearIssuePagination ? (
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
          {showLinearIssuePagination ? (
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
          {showLinearIssuePagination ? (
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
