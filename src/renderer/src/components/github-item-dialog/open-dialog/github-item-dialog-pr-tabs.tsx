import React from 'react'
import { ChecksPanelLoadingAnnouncement } from '@/components/right-sidebar/checks-panel/presentation/checks-panel-loading-announcement'
import { FileText, ListChecks, LoaderCircle, MessageSquare, RefreshCw } from 'lucide-react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { loadAfterMonacoUiLocale } from '@/lib/editor/monaco/monaco-ui-locale'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ConversationPanel } from '@/components/github/ConversationPanel'
import {
  resolvePullRequestRepo,
  type ItemDialogTab
} from '@/components/github/github-work-item-identity'
import { canUseGitHubRepoContext } from '@/lib/work-items/github/github-source-runtime-context'
import { useTranslate } from '@/i18n/use-translate'
import { pullRequestFileTotal } from '#shared/github/pull-requests/pull-request-file-total'
import type { PRComment } from '#shared/github/comments/comment-types'
import type { GitHubAssignableUser } from '#shared/github/pull-requests/pull-request-types'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '#shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { ChecksTab } from '../inspect-pull-request/checks-tab'
import { ConversationTab } from '../discuss-item/conversation-tab'
import type { GitHubItemDialogProjectOrigin } from '../load-item-details/github-item-dialog-types'
import {
  patchCachedPRChecks,
  patchCachedPRReviewRequests,
  patchCachedWorkItemBody
} from '../load-item-details/work-item-details-cache'

// Why: the viewer pulls in Monaco; a static import would make every Tasks open load it.
const PRFilesCombinedDiffViewer = lazyWithPreload(
  () =>
    loadAfterMonacoUiLocale(
      () => import('../inspect-pull-request/pr-files-combined-diff-viewer')
    ).then((module) => ({
      default: module.PRFilesCombinedDiffViewer
    })),
  { reloadKey: 'github-item-dialog-files' }
)

export function GitHubItemDialogPRTabs({
  workItem,
  displayWorkItem,
  repoPath,
  effectiveRepoId,
  sourceContext,
  projectOrigin,
  details,
  detailsCacheKey,
  loading,
  detailsLoaded,
  localState,
  onStateChange,
  onMutated,
  onCommentAdded,
  onReviewRequestsChange,
  tab,
  setTab,
  pendingViewedPaths,
  onViewedChange
}: {
  workItem: GitHubWorkItem
  displayWorkItem: GitHubWorkItem | null
  repoPath: string | null
  effectiveRepoId: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin?: GitHubItemDialogProjectOrigin
  details: GitHubWorkItemDetails | null
  detailsCacheKey: string | null
  loading: boolean
  detailsLoaded: boolean
  localState: GitHubWorkItem['state']
  onStateChange: (state: GitHubWorkItem['state']) => void
  onMutated: () => void
  onCommentAdded: (comment: PRComment) => void
  onReviewRequestsChange?: (
    itemKey: { id: string; repoId: string },
    reviewRequests: GitHubAssignableUser[]
  ) => void
  tab: ItemDialogTab
  setTab: (tab: ItemDialogTab) => void
  pendingViewedPaths: ReadonlySet<string>
  onViewedChange: (path: string, viewed: boolean) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const body = details?.body ?? ''
  const comments = details?.comments ?? []
  const timelineItems = details?.timelineItems ?? []
  const files = details?.files ?? []
  const filesUnavailable = details?.filesUnavailable ?? false
  const canUseFilesRepoContext = canUseGitHubRepoContext(repoPath, sourceContext)
  const checks = details?.checks ?? []

  const hasFiles = canUseFilesRepoContext && files.length > 0
  const fileTotal = pullRequestFileTotal(files.length, details?.item.changedFiles)
  const prRepo = React.useMemo(
    () => (hasFiles ? resolvePullRequestRepo(workItem, projectOrigin) : null),
    [hasFiles, workItem, projectOrigin]
  )
  const isPullRequest = workItem.type === 'pr'
  React.useEffect(() => {
    if (isPullRequest) {
      PRFilesCombinedDiffViewer.preload()
    }
  }, [isPullRequest])
  const filesLoading = (
    <div className="flex items-center justify-center py-10">
      <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
    </div>
  )
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => {
        if (value === 'conversation' || value === 'checks' || value === 'files') {
          setTab(value)
        }
      }}
      className="flex h-full min-h-0 flex-col gap-0"
    >
      {/* Why: stays mounted across tabs so one polite status covers a sustained cold read (same as the PR page). */}
      <ChecksPanelLoadingAnnouncement
        loading={loading && !detailsLoaded}
        reviewKey={detailsCacheKey ?? ''}
      />
      <TabsList
        variant="line"
        aria-label={t('auto.components.GitHubItemDialog.a2495e4784', 'Pull request')}
        className="mx-4 mt-2 justify-start gap-3 border-b border-border/60 bg-transparent"
      >
        <TabsTrigger value="conversation" className="px-2">
          <MessageSquare className="size-3.5" />
          {t('auto.components.GitHubItemDialog.e30a5470c9', 'Conversation')}
        </TabsTrigger>
        {workItem.type === 'pr' && (
          <>
            <TabsTrigger value="checks" className="px-2">
              <ListChecks className="size-3.5" />
              {t('auto.components.GitHubItemDialog.4bd1f5b055', 'Checks')}
              {checks.length > 0 && (
                <span className="ml-1 text-[10px] text-muted-foreground">{checks.length}</span>
              )}
            </TabsTrigger>
            <TabsTrigger value="files" className="px-2">
              <FileText className="size-3.5" />
              {t('auto.components.GitHubItemDialog.999b5ad7d9', 'Files')}
              {files.length > 0 && (
                <span className="ml-1 text-[10px] text-muted-foreground">{fileTotal}</span>
              )}
            </TabsTrigger>
          </>
        )}
      </TabsList>

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
        <ConversationPanel key={detailsCacheKey}>
          <ConversationTab
            item={displayWorkItem ?? workItem}
            repoPath={repoPath}
            repoId={effectiveRepoId}
            sourceContext={sourceContext}
            body={body}
            bodyUnavailable={details?.bodyUnavailable}
            bodyImageUrls={details?.bodyImageUrls}
            comments={comments}
            commentsUnavailable={details?.commentsLoaded === false}
            timelineItems={timelineItems}
            files={files}
            headSha={details?.headSha}
            baseSha={details?.baseSha}
            loading={loading}
            detailsLoaded={detailsLoaded}
            checks={checks}
            localState={localState}
            onStateChange={onStateChange}
            projectOrigin={projectOrigin}
            onMutated={onMutated}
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
            onCommentAdded={onCommentAdded}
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

        {workItem.type === 'pr' && (
          <>
            <TabsContent value="checks" className="mt-0">
              <ChecksTab
                item={displayWorkItem ?? workItem}
                repoPath={repoPath}
                repoId={effectiveRepoId}
                sourceContext={sourceContext}
                headSha={details?.headSha}
                checks={checks}
                loading={loading || !detailsLoaded}
                variant="page"
                onChecksUpdated={(nextChecks, refreshedOwner) => {
                  if (detailsCacheKey) {
                    patchCachedPRChecks(detailsCacheKey, nextChecks, refreshedOwner)
                  }
                }}
              />
            </TabsContent>

            <TabsContent value="files" className="mt-0 h-full min-h-0 overflow-hidden">
              {(loading || !detailsLoaded) && files.length === 0 ? (
                filesLoading
              ) : !canUseFilesRepoContext ? (
                // Why: without a repo path or runtime host the viewer would call IPC with empty ids; diff loads and review comments both fail silently.
                <div className="px-4 py-10 text-center text-[12px] text-muted-foreground">
                  {t(
                    'auto.components.GitHubItemDialog.00f55cc17b',
                    'Repository access is unavailable for this pull request.'
                  )}
                </div>
              ) : filesUnavailable && files.length === 0 ? (
                // Why: file fetch failed (rate limit, auth, unresolved remote); offer a retry instead of implying the PR is empty.
                <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
                  <div className="text-[12px] text-muted-foreground">
                    {t(
                      'auto.components.GitHubItemDialog.filesUnavailable',
                      "Couldn't load changed files."
                    )}
                  </div>
                  <Button variant="outline" size="sm" onClick={onMutated}>
                    <RefreshCw className="size-3.5" />
                    {t('auto.components.GitHubItemDialog.filesRetry', 'Retry')}
                  </Button>
                </div>
              ) : files.length === 0 ? (
                <div className="px-4 py-10 text-center text-[12px] text-muted-foreground">
                  {t('auto.components.GitHubItemDialog.3cd5ae5b7b', 'No files changed.')}
                </div>
              ) : (
                <PRFilesCombinedDiffViewer.WithFallback
                  fallback={filesLoading}
                  files={files}
                  fileTotal={fileTotal}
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
                  onCommentAdded={onCommentAdded}
                  onViewedChange={onViewedChange}
                />
              )}
            </TabsContent>
          </>
        )}
      </div>
    </Tabs>
  )
}
