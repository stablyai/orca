import { useRef } from 'react'
import { RailPageScroll } from '@/components/rail-page/RailPage'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { TaskPageGroups } from '../../task-page-groups'
import { PaginationBar } from '../../PaginationBar'
import { TaskPageGitHubRows } from '../listing/Rows'
import { GitHubTaskListHeader } from '../listing/GitHubTaskListHeader'
import { GitHubTaskListSkeleton } from '../listing/GitHubTaskListSkeleton'
import { gitHubPRWhoChange } from '../listing/task-page-pr-chips'
import type { ViewerPullRequestFailure } from './use-task-page-github-viewer-pull-requests'

function failureSource(failure: ViewerPullRequestFailure): string {
  return failure.login ? `${failure.login}@${failure.host}` : failure.host
}

/** Pull requests you opened or were asked to review, in any repository your GitHub accounts reach. */
export function TaskPageGitHubViewerPullRequestList({
  groups
}: {
  groups: Pick<
    TaskPageGroups,
    | 'repoCatalog'
    | 'repoScope'
    | 'codeHostDetail'
    | 'githubMutations'
    | 'githubListing'
    | 'githubSearchActions'
    | 'githubViewer'
    | 'workspaceActions'
  >
}): React.JSX.Element {
  const t = useTranslate()
  const scrollRef = useRef<HTMLDivElement>(null)
  const viewer = groups.githubViewer
  const { activeGithubTaskKind } = groups.githubMutations
  const { showPRManagementColumns, githubTaskGridClass } = groups.githubListing
  const { applyPRFilterChange } = groups.githubSearchActions
  const showSkeleton = viewer.queryAnchored && viewer.loading && viewer.items.length === 0
  const lastLoadedPage = viewer.pages.length - 1
  const totalPages = Math.max(1, viewer.pages.length + (viewer.hasMore ? 1 : 0))
  const showEmptyState =
    viewer.queryAnchored &&
    !showSkeleton &&
    !viewer.loading &&
    viewer.items.length === 0 &&
    // A failed account may hold matches, so an empty merge proves nothing.
    viewer.failures.length === 0 &&
    viewer.pages.length > 0
  return (
    <div className="@container flex min-h-0 min-w-0 max-h-full flex-col overflow-hidden bg-background">
      <RailPageScroll
        ref={scrollRef}
        containerGutter
        data-task-list-scroll="github-viewer"
        className="min-h-0 flex-initial overflow-auto scrollbar-sleek scrollbar-sleek-lg"
      >
        <GitHubTaskListHeader
          taskKind={activeGithubTaskKind}
          gridClass={githubTaskGridClass}
          showPRManagementColumns={showPRManagementColumns}
        />

        {viewer.queryAnchored
          ? viewer.failures.map((failure) => (
              <div
                key={failure.key}
                role="alert"
                aria-atomic="true"
                className="border-b border-border/50 bg-destructive/10 px-4 py-3 text-sm text-destructive"
              >
                {failure.host
                  ? t(
                      'auto.components.TaskPage.viewerSearchFailedFor',
                      "Couldn't search {{source}}",
                      {
                        source: failureSource(failure)
                      }
                    )
                  : t('auto.components.TaskPage.viewerSearchFailed', "Couldn't search GitHub")}{' '}
                — {failure.message}
              </div>
            ))
          : null}

        {!viewer.queryAnchored ? (
          <div className="px-4 py-10 text-center">
            <p className="text-base font-medium text-foreground">
              {t(
                'auto.components.TaskPage.viewerScopeNeedsYouTitle',
                'All of GitHub lists only your pull requests'
              )}
            </p>
            <p className="mt-2 text-sm text-muted-foreground">
              {t(
                'auto.components.TaskPage.viewerScopeNeedsYouDescription',
                'Show the ones you opened or the ones waiting for your review. To list everyone’s, choose a project.'
              )}
            </p>
            <div className="mt-4 flex justify-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => applyPRFilterChange(gitHubPRWhoChange('mine'))}
              >
                {t('auto.components.TaskPage.7698af5263', 'Mine')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => applyPRFilterChange(gitHubPRWhoChange('reviewing'))}
              >
                {t('auto.components.TaskPage.gitlabInvolvementReviewing', 'Reviewing')}
              </Button>
            </div>
          </div>
        ) : null}

        {viewer.queryAnchored && viewer.noAccounts && !viewer.loading ? (
          <div className="px-4 py-10 text-center">
            <p className="text-base font-medium text-foreground">
              {t('auto.components.TaskPage.viewerScopeNoAccountTitle', 'No GitHub account found')}
            </p>
            <p className="mt-2 text-sm text-muted-foreground">
              {t(
                'auto.components.TaskPage.viewerScopeNoAccountDescription',
                'All of GitHub searches with the accounts your GitHub projects use. Add a GitHub project first.'
              )}
            </p>
          </div>
        ) : null}

        {showSkeleton ? (
          <GitHubTaskListSkeleton
            gridClass={githubTaskGridClass}
            showPRManagementColumns={showPRManagementColumns}
          />
        ) : null}

        {showEmptyState && !viewer.noAccounts ? (
          <div className="px-4 py-10 text-center">
            <p className="text-base font-medium text-foreground">
              {t('auto.components.TaskPage.viewerScopeEmptyTitle', 'No matching pull requests')}
            </p>
            <p className="mt-2 text-sm text-muted-foreground">
              {t(
                'auto.components.TaskPage.viewerScopeEmptyDescription',
                'Nothing on GitHub matches this search for your accounts.'
              )}
            </p>
          </div>
        ) : null}

        <TaskPageGitHubRows
          groups={groups}
          items={showSkeleton || !viewer.queryAnchored ? null : viewer.items}
          loadChecks={viewer.loadChecks}
          showRepositorySlug
        />
      </RailPageScroll>

      {viewer.queryAnchored && !showSkeleton && totalPages > 1 ? (
        <div className="flex-none border-t border-border/50 bg-background">
          <PaginationBar
            currentPage={viewer.currentPage}
            totalPages={totalPages}
            loadingTarget={viewer.loadingPage}
            disabled={viewer.loading && viewer.loadingPage === 0}
            onPageChange={(page) => {
              if (page <= lastLoadedPage + 1) {
                // As the project pager does: a new page starts at its first row.
                if (scrollRef.current) {
                  scrollRef.current.scrollTop = 0
                }
                viewer.showPage(page)
              }
            }}
          />
        </div>
      ) : null}
    </div>
  )
}
