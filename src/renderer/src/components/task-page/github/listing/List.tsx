import type { TaskPageGroups } from '../../task-page-groups'
import { RailPageScroll } from '@/components/rail-page/RailPage'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { GitHubTaskListErrorBanners } from './GitHubTaskListErrorBanners'
import { GitHubTaskListHeader } from './GitHubTaskListHeader'
import { GitHubTaskListSkeleton } from './GitHubTaskListSkeleton'
import { GitHubTaskSourceNotices } from './GitHubTaskSourceNotices'
import { TaskPageGitHubRows } from './Rows'
import { PaginationBar } from '../../PaginationBar'
import { supersedeGitHubListScrollRestore } from './task-page-github-list-scroll-restore'
function PluginTaskSourceFallbackBanner({
  sources,
  onSelectSource
}: {
  sources: TaskPageGroups['listOptions']['fallbackPluginTaskSources']
  onSelectSource: (
    sourceKey: TaskPageGroups['listOptions']['fallbackPluginTaskSources'][number]['sourceKey']
  ) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 bg-muted/35 px-4 py-2.5 text-sm text-foreground"
    >
      <span className="text-muted-foreground">
        {t(
          'auto.components.TaskPage.pluginTaskSourceFallbackHint',
          'A plugin task source can handle these repositories:'
        )}
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        {sources.map((source) => (
          <Button
            key={source.sourceKey}
            variant="outline"
            size="sm"
            onClick={() => onSelectSource(source.sourceKey)}
          >
            {source.title}
          </Button>
        ))}
      </div>
    </div>
  )
}

export function TaskPageGitHubList({
  groups
}: {
  groups: Pick<
    TaskPageGroups,
    | 'repoCatalog'
    | 'repoScope'
    | 'listOptions'
    | 'sourceState'
    | 'resumeState'
    | 'availabilityNotices'
    | 'githubPages'
    | 'githubScroll'
    | 'githubLoad'
    | 'codeHostDetail'
    | 'githubSources'
    | 'githubMutations'
    | 'githubListing'
    | 'githubPaging'
    | 'workspaceActions'
  >
}): React.JSX.Element | null {
  const { selectedRepos } = groups.repoScope
  const { fallbackPluginTaskSources } = groups.listOptions
  const { sourceRepoSelection } = groups.sourceState
  const { taskSourceManuallyChangedRef } = groups.resumeState
  const { openTaskPage, updateSettings } = appStoreActions
  const { githubEmptyState } = groups.availabilityNotices
  const {
    githubResumeContextKey,
    pages,
    currentPage,
    setCurrentPage,
    currentPageRef,
    loadingTargetPage
  } = groups.githubPages
  const {
    githubListScrollRef,
    githubListScrollTopRef,
    pendingGithubScrollRestoreRef,
    githubListRestoreWriteRef,
    taskListPositionRef
  } = groups.githubScroll
  const { tasksError, failedCount, githubUnavailable, githubListRevalidating } = groups.githubLoad
  const { perRepoSourceState, unresolvedSourceRepos, retryingSourceKeys, handleRetryIssuesFetch } =
    groups.githubSources
  const { activeGithubTaskKind } = groups.githubMutations
  const {
    githubListPending,
    filteredWorkItems,
    softHiddenVisibleCount,
    showGitHubTaskSkeletons,
    showPRManagementColumns,
    githubTaskGridClass,
    totalPages
  } = groups.githubListing
  const { handleLoadNextPage } = groups.githubPaging
  const allSelectedOwnedByOtherSources =
    sourceRepoSelection.consumedRepos.length === 0 &&
    sourceRepoSelection.excludedByOtherOwners.length > 0
  const hasGitHubFailureOrUnresolved =
    allSelectedOwnedByOtherSources ||
    Boolean(tasksError) ||
    githubUnavailable ||
    failedCount > 0 ||
    unresolvedSourceRepos.length > 0 ||
    perRepoSourceState.some((s) => Boolean(s.error))
  return (
    // Join the table shell to filter chrome without a doubled seam.
    <div className="@container flex min-h-0 min-w-0 max-h-full flex-col overflow-hidden bg-background">
      <RailPageScroll
        containerGutter
        ref={githubListScrollRef}
        data-task-list-scroll="github"
        className="min-h-0 flex-initial overflow-auto scrollbar-sleek scrollbar-sleek-lg"
        onScroll={(event) => {
          const state = useAppStore.getState()
          if (state.activeView !== 'tasks' || state.taskPageData.openGitHubWorkItem) {
            return
          }
          const scrollTop = event.currentTarget.scrollTop
          // Ignore restore echoes but let real scrolls supersede pending restores so position saving can resume.
          if (
            !supersedeGitHubListScrollRestore({
              scrollTop,
              pendingRestoreRef: pendingGithubScrollRestoreRef,
              restoreWriteRef: githubListRestoreWriteRef
            })
          ) {
            return
          }
          githubListScrollTopRef.current = scrollTop
          taskListPositionRef.current = {
            contextKey: githubResumeContextKey,
            page: currentPageRef.current,
            scrollTop
          }
        }}
      >
        <GitHubTaskListHeader
          taskKind={activeGithubTaskKind}
          gridClass={githubTaskGridClass}
          showPRManagementColumns={showPRManagementColumns}
        />
        <GitHubTaskListErrorBanners
          tasksError={tasksError}
          githubUnavailable={githubUnavailable}
          failedCount={failedCount}
          selectedCount={selectedRepos.length}
        />
        <GitHubTaskSourceNotices
          sourceStates={perRepoSourceState}
          unresolvedRepos={unresolvedSourceRepos}
          listPending={githubListPending}
          retryingSourceKeys={retryingSourceKeys}
          onRetry={handleRetryIssuesFetch}
        />
        {hasGitHubFailureOrUnresolved && fallbackPluginTaskSources.length > 0 ? (
          <PluginTaskSourceFallbackBanner
            sources={fallbackPluginTaskSources}
            onSelectSource={(sourceKey) => {
              taskSourceManuallyChangedRef.current = true
              openTaskPage({ taskSource: sourceKey }, { recordTasksInteraction: false })
              void updateSettings({ defaultTaskSource: sourceKey }).catch(() => undefined)
            }}
          />
        ) : null}
        {showGitHubTaskSkeletons ? (
          <GitHubTaskListSkeleton
            gridClass={githubTaskGridClass}
            showPRManagementColumns={showPRManagementColumns}
          />
        ) : null}

        {/* Why: suppress the generic empty state when any error banner is
                    visible (IPC reject via tasksError, cross-repo partial failure
                    via failedCount, or per-repo issue-side error). Showing
                    "No matching GitHub work" next to "Couldn't load issues from X/Y"
                    is contradictory and misleads the user into thinking they
                    typed the wrong query. */}
        {/* Why: soft-hidden membership exits must not look like an empty
                    query when pager/count still implies items remain — but on a
                    single page (totalPages <= 1) there's nothing else to show, so
                    surface the empty state instead of a blank panel. */}
        {!showGitHubTaskSkeletons &&
        filteredWorkItems.length === 0 &&
        (softHiddenVisibleCount === 0 || totalPages <= 1) &&
        !tasksError &&
        !githubUnavailable &&
        failedCount === 0 &&
        unresolvedSourceRepos.length === 0 &&
        perRepoSourceState.every((s) => !s.error) ? (
          <div className="px-4 py-10 text-center">
            <p className="text-base font-medium text-foreground">{githubEmptyState.title}</p>
            <p className="mt-2 text-sm text-muted-foreground">{githubEmptyState.description}</p>
          </div>
        ) : null}

        <TaskPageGitHubRows groups={groups} />
      </RailPageScroll>

      {/* Why: pagination sits outside the scroll container so it
                  remains pinned at the bottom of the panel rather than
                  hiding below the last row inside the scrolling region. */}
      {(filteredWorkItems.length > 0 || softHiddenVisibleCount > 0) &&
      !showGitHubTaskSkeletons &&
      totalPages > 1 ? (
        <div className="flex-none border-t border-border/50 bg-background">
          <PaginationBar
            currentPage={currentPage}
            totalPages={totalPages}
            loadingTarget={loadingTargetPage}
            disabled={githubListRevalidating}
            onPageChange={(page) => {
              pendingGithubScrollRestoreRef.current = null
              githubListScrollTopRef.current = 0
              if (githubListScrollRef.current) {
                githubListScrollRef.current.scrollTop = 0
              }
              if (pages[page] !== null && pages[page] !== undefined) {
                currentPageRef.current = page
                setCurrentPage(page)
              } else {
                void handleLoadNextPage(page)
              }
            }}
          />
        </div>
      ) : null}
    </div>
  )
}
