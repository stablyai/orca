import React from 'react'
import { FileText, ListChecks, MessageSquare, RefreshCw } from 'lucide-react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { loadAfterMonacoUiLocale } from '@/lib/editor/monaco/monaco-ui-locale'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ConversationPanel } from '@/components/github/ConversationPanel'
import {
  resolvePullRequestRepo,
  type ItemDialogTab
} from '@/components/github/github-work-item-identity'
import { getCheckCounts } from '@/components/github/pr-check-counts'
import { useTranslate } from '@/i18n/use-translate'
import { canUseGitHubRepoContext } from '@/lib/work-items/github/github-source-runtime-context'
import type {
  GitHubAssignableUser,
  GitHubPRFile
} from '#shared/github/pull-requests/pull-request-types'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '#shared/github/work-items/work-item-types'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { PRComment } from '#shared/github/comments/comment-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import type { PullRequestPageProjectOrigin } from '../page-types'
import {
  patchCachedPRChecks,
  patchCachedPRReviewRequests,
  patchCachedWorkItemBody
} from '@/components/github-item-dialog/load-item-details/work-item-details-cache'
import { ChecksPanelLoadingAnnouncement } from '@/components/right-sidebar/checks-panel/presentation/checks-panel-loading-announcement'
import { ConversationTab } from '../conversation/tab'
import { ChecksTab } from '../checks/tab'
import { PRFilesLoading } from '../files/files-loading'

// Why: the viewer pulls in Monaco; a static import would make every Tasks open load it.
const PRFilesCombinedDiffViewer = lazyWithPreload(
  () =>
    loadAfterMonacoUiLocale(() => import('../files/combined-diff-viewer')).then((module) => ({
      default: module.PRFilesCombinedDiffViewer
    })),
  { reloadKey: 'pull-request-page-files' }
)

export function PullRequestPageTabs({
  tab,
  onTabChange,
  workItem,
  displayWorkItem,
  repoPath,
  effectiveRepoId,
  sourceContext,
  projectOrigin,
  body,
  bodyImageUrls,
  comments,
  files,
  filesUnavailable,
  checks,
  loading,
  detailsLoaded,
  details,
  detailsCacheKey,
  pendingViewedPaths,
  invalidateCurrentDetailsCache,
  appendOptimisticComment,
  handlePRFileViewedChange,
  onReviewRequestsChange,
  statusStrip,
  fixChecksRequested,
  onFixChecksRequestHandled,
  onFixingChecksChange
}: {
  tab: ItemDialogTab
  onTabChange: (value: ItemDialogTab) => void
  workItem: GitHubWorkItem
  displayWorkItem: GitHubWorkItem | null
  repoPath: string | null
  effectiveRepoId: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin: PullRequestPageProjectOrigin | undefined
  body: string
  bodyImageUrls?: Record<string, string>
  comments: PRComment[]
  files: GitHubPRFile[]
  filesUnavailable: boolean
  checks: PRCheckDetail[]
  loading: boolean
  detailsLoaded: boolean
  details: GitHubWorkItemDetails | null
  detailsCacheKey: string | null
  pendingViewedPaths: ReadonlySet<string>
  invalidateCurrentDetailsCache: () => void
  appendOptimisticComment: (comment: PRComment) => void
  handlePRFileViewedChange: (path: string, viewed: boolean) => Promise<boolean>
  onReviewRequestsChange?: (
    itemKey: { id: string; repoId: string },
    reviewRequests: GitHubAssignableUser[]
  ) => void
  /** Sits between the tab list and the scrolling content, so it stays put on every tab. */
  statusStrip: React.ReactNode
  fixChecksRequested: boolean
  onFixChecksRequestHandled: () => void
  onFixingChecksChange: (fixing: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  React.useEffect(() => PRFilesCombinedDiffViewer.preload(), [])
  const failingCount = getCheckCounts(checks).failing
  const hasFiles = files.length > 0
  const prRepo = React.useMemo(
    () => (hasFiles ? resolvePullRequestRepo(workItem, projectOrigin) : null),
    [hasFiles, workItem, projectOrigin]
  )
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => {
        if (value === 'conversation' || value === 'checks' || value === 'files') {
          onTabChange(value)
        }
      }}
      className="flex h-full min-h-0 flex-col gap-0"
    >
      {/* Why: stays mounted across tabs so one polite status covers a sustained cold read. */}
      <ChecksPanelLoadingAnnouncement
        loading={loading && !detailsLoaded}
        reviewKey={detailsCacheKey ?? ''}
      />
      {/* Why: the line variant already underlines the active tab via ::after; a second border would box the trigger. */}
      <div className="flex h-[38px] shrink-0 items-end border-b border-border/60 px-6">
        {/* Why: pull the list left by its own padding so the first tab's box, and its underline, start on the page edge. */}
        <TabsList
          variant="line"
          aria-label={t('pullRequestTab.title', 'Pull Request')}
          className="-ml-[3px]"
        >
          <TabsTrigger value="conversation">
            <MessageSquare className="size-3.5" />
            {t('auto.components.PullRequestPage.9e8d45700e', 'Conversation')}
          </TabsTrigger>
          <TabsTrigger value="checks">
            <ListChecks className="size-3.5" />
            {t('auto.components.PullRequestPage.94d95cf1f7', 'Checks')}
            {failingCount > 0 ? (
              <span className="ml-1 rounded-full bg-destructive/15 px-1.5 text-2xs text-destructive">
                {/* Why: the tint alone says these are failures; spell it out for assistive tech. */}
                <span aria-hidden="true">{failingCount}</span>
                <span className="sr-only">
                  {t(
                    'auto.components.PullRequestPage.statusChecksFailing',
                    '{{count}} checks failing',
                    { count: failingCount, defaultValue_one: '{{count}} check failing' }
                  )}
                </span>
              </span>
            ) : checks.length > 0 ? (
              <span className="ml-1 rounded-full bg-muted px-1.5 text-2xs text-muted-foreground">
                {checks.length}
              </span>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="files">
            <FileText className="size-3.5" />
            {t('auto.components.PullRequestPage.filesTab', 'Files')}
            {files.length > 0 && (
              <span className="ml-1 rounded-full bg-muted px-1.5 text-2xs text-muted-foreground">
                {files.length > 999 ? '999+' : files.length}
              </span>
            )}
          </TabsTrigger>
        </TabsList>
      </div>
      {statusStrip}

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
        <ConversationPanel key={detailsCacheKey}>
          <ConversationTab
            item={displayWorkItem ?? workItem}
            repoPath={repoPath}
            repoId={effectiveRepoId}
            sourceContext={sourceContext}
            body={body}
            bodyUnavailable={details?.bodyUnavailable}
            bodyImageUrls={bodyImageUrls}
            comments={comments}
            commentsUnavailable={details?.commentsLoaded === false}
            files={files}
            headSha={details?.headSha}
            baseSha={details?.baseSha}
            loading={loading}
            detailsLoaded={detailsLoaded}
            checks={checks}
            participants={details?.participants ?? []}
            projectOrigin={projectOrigin}
            onMutated={invalidateCurrentDetailsCache}
            onChecksUpdated={(nextChecks, refreshedOwner) => {
              if (detailsCacheKey) {
                patchCachedPRChecks(detailsCacheKey, nextChecks, refreshedOwner)
              }
            }}
            onBodyUpdated={(nextBody, representation) => {
              if (detailsCacheKey) {
                patchCachedWorkItemBody(detailsCacheKey, nextBody, representation)
              }
            }}
            onCommentAdded={appendOptimisticComment}
            onReviewersRequested={(nextReviewRequests) => {
              if (detailsCacheKey) {
                patchCachedPRReviewRequests(detailsCacheKey, nextReviewRequests)
              }
              onReviewRequestsChange?.(
                { id: workItem.id, repoId: workItem.repoId },
                nextReviewRequests
              )
            }}
          />
        </ConversationPanel>

        {/* Why: stay mounted so a Fix checks launch keeps its setup/fallback dialog when the user switches tabs. */}
        <TabsContent value="checks" forceMount className="mt-0 data-[state=inactive]:hidden">
          <ChecksTab
            item={workItem}
            repoPath={repoPath}
            repoId={effectiveRepoId}
            sourceContext={sourceContext}
            headSha={details?.headSha}
            checks={checks}
            loading={loading || !detailsLoaded}
            variant="page"
            fixRequested={fixChecksRequested && tab === 'checks'}
            onFixRequestHandled={onFixChecksRequestHandled}
            onFixingChange={onFixingChecksChange}
            onChecksUpdated={(nextChecks, refreshedOwner) => {
              if (detailsCacheKey) {
                patchCachedPRChecks(detailsCacheKey, nextChecks, refreshedOwner)
              }
            }}
          />
        </TabsContent>

        <TabsContent value="files" className="mt-0 h-full min-h-0 overflow-hidden">
          {loading && files.length === 0 ? (
            <PRFilesLoading />
          ) : files.length === 0 &&
            !effectiveRepoId &&
            !canUseGitHubRepoContext(repoPath, sourceContext) ? (
            // Why: file diffs read through a project; a pull request outside every project has none to read.
            <div className="px-6 py-10 text-center text-[12px] text-muted-foreground">
              {t(
                'auto.components.PullRequestPage.filesNeedLocalRepo',
                'Add this repository as a project to read its changed files.'
              )}
            </div>
          ) : filesUnavailable && files.length === 0 ? (
            // Why: fetch failed (rate limit/auth/unresolved remote); offer retry instead of implying the PR is empty.
            <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
              <div className="text-[12px] text-muted-foreground">
                {t(
                  'auto.components.PullRequestPage.filesUnavailable',
                  "Couldn't load changed files."
                )}
              </div>
              <Button variant="outline" size="toolbar" onClick={invalidateCurrentDetailsCache}>
                <RefreshCw className="size-3.5" />
                {t('auto.components.PullRequestPage.filesRetry', 'Retry')}
              </Button>
            </div>
          ) : files.length === 0 && !detailsLoaded ? (
            // Why: no read is running or owed (e.g. no repo route), so nothing confirms the PR changed no files.
            <div className="px-6 py-10 text-center text-[12px] text-muted-foreground">
              {t(
                'auto.components.sidebar.worktreeCardPrDisplay.prDetailsUnavailable',
                'PR details unavailable'
              )}
            </div>
          ) : files.length === 0 ? (
            <div className="px-6 py-10 text-center text-[12px] text-muted-foreground">
              {t('auto.components.PullRequestPage.6ad2c1ab9c', 'No files changed.')}
            </div>
          ) : (
            <PRFilesCombinedDiffViewer.WithFallback
              fallback={<PRFilesLoading />}
              files={files}
              comments={comments}
              repoPath={repoPath ?? ''}
              repoId={effectiveRepoId ?? ''}
              sourceContext={sourceContext}
              prNumber={workItem.number}
              prRepo={prRepo}
              prUrl={workItem.url}
              headSha={details?.headSha}
              baseSha={details?.baseSha}
              pendingViewedPaths={pendingViewedPaths}
              onCommentAdded={appendOptimisticComment}
              onViewedChange={handlePRFileViewedChange}
            />
          )}
        </TabsContent>
      </div>
    </Tabs>
  )
}
