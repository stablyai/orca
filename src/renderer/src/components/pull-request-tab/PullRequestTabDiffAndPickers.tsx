import React, { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Check, FileText, LoaderCircle, MessageSquareText, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { PRFilesCombinedDiffViewer } from '@/components/pull-request-page/files/combined-diff-viewer'
import { PRFilesLoading } from '@/components/pull-request-page/files/files-loading'
import { runIssueUpdate } from '@/components/github/github-work-item-edit-mutations'
import { resolvePullRequestRepo } from '@/components/github/github-work-item-identity'
import { useRepoLabels } from '@/lib/work-items/github/useGitHubRepoMetadata'
import { getGitHubRepoRoutingTarget } from '@/lib/work-items/github/github-source-runtime-context'
import { useImmediateMutation } from '@/hooks/useImmediateMutation'
import { useAppStore } from '@/store/index'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import type { GitHubPRFile } from '../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { PRComment } from '../../../../shared/github/comments/comment-types'

const MAX_SIDE_FILES = 10

export function PullRequestTabLabelsPicker({
  item,
  repoPath,
  repoId,
  sourceContext,
  localLabels,
  onLabelsChange,
  onMutated
}: {
  item: GitHubWorkItem
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  localLabels: string[]
  onLabelsChange: (labels: string[]) => void
  onMutated: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const patchWorkItem = useAppStore((s) => s.patchWorkItem)
  const ownerTarget = useAppStore(
    useShallow((s) => getGitHubRepoRoutingTarget(s, item.repoId ?? repoId ?? null, sourceContext))
  )
  const prRepo = useMemo(() => resolvePullRequestRepo(item, undefined), [item])
  const repoLabels = useRepoLabels(repoPath, item.repoId ?? repoId, {
    target: ownerTarget,
    ownerRepo: prRepo
  })
  const { isPending, run } = useImmediateMutation()

  const handleToggle = (label: string) => {
    const isAdding = !localLabels.includes(label)
    const prevLabels = localLabels
    const nextLabels = isAdding
      ? [...prevLabels, label]
      : prevLabels.filter((entry) => entry !== label)
    run('labels', {
      mutate: () =>
        runIssueUpdate({
          repoId: item.repoId,
          repoPath,
          sourceContext,
          projectOrigin: undefined,
          issueRepo: prRepo,
          type: item.type,
          number: item.number,
          updates: isAdding ? { addLabels: [label] } : { removeLabels: [label] }
        }),
      onOptimistic: () => {
        onLabelsChange(nextLabels)
        patchWorkItem(item.id, { labels: nextLabels }, item.repoId, {
          sourceContext,
          ownerRepo: prRepo
        })
      },
      onRevert: () => {
        onLabelsChange(prevLabels)
        patchWorkItem(item.id, { labels: prevLabels }, item.repoId, {
          sourceContext,
          ownerRepo: prRepo
        })
      },
      onSuccess: () => onMutated(),
      onError: (err) => toast.error(err)
    })
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between px-2 py-1 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
        <span>{t('pullRequestTab.more.labels', 'Labels')}</span>
        {isPending('labels') || repoLabels.loading ? (
          <LoaderCircle className="size-3 animate-spin" />
        ) : null}
      </div>
      {repoLabels.error ? (
        <div className="px-2 py-3 text-center text-xs text-destructive">{repoLabels.error}</div>
      ) : repoLabels.data.length === 0 && !repoLabels.loading ? (
        <div className="px-2 py-3 text-center text-xs text-muted-foreground">
          {t('pullRequestTab.more.noLabels', 'No labels found.')}
        </div>
      ) : (
        <div className="max-h-64 overflow-y-auto scrollbar-sleek">
          {repoLabels.data.map((label) => {
            const selected = localLabels.includes(label)
            return (
              <button
                key={label}
                type="button"
                onClick={() => handleToggle(label)}
                className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs hover:bg-accent"
              >
                <span
                  className={cn(
                    'flex size-3.5 shrink-0 items-center justify-center rounded-sm border',
                    selected ? 'border-primary bg-primary text-primary-foreground' : 'border-input'
                  )}
                >
                  {selected ? <Check className="size-2.5" /> : null}
                </span>
                <span className="min-w-0 flex-1 truncate">{label}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function PullRequestTabFilesChanged({
  files,
  onOpenFileDiff,
  onOpenAllDiff
}: {
  files: GitHubPRFile[]
  onOpenFileDiff: (filePath: string) => void
  onOpenAllDiff: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const visible = files.slice(0, MAX_SIDE_FILES)
  const remaining = files.length - visible.length
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between pl-0.5 text-xs text-muted-foreground">
        <span>{t('pullRequestTab.side.filesChanged', 'Files changed')}</span>
        <span className="font-mono text-[11px]">{files.length}</span>
      </div>
      <div className="space-y-0.5">
        {visible.map((file) => {
          const slash = file.path.lastIndexOf('/')
          const name = slash !== -1 ? file.path.slice(slash + 1) : file.path
          return (
            <button
              key={file.path}
              type="button"
              title={file.path}
              onClick={() => onOpenFileDiff(file.path)}
              className="flex min-h-7 w-full items-center gap-1.5 rounded-md px-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
            >
              {file.viewerViewedState === 'VIEWED' ? (
                <Check className="size-3 shrink-0 text-status-success" />
              ) : (
                <FileText className="size-3 shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0 flex-1 truncate">{name}</span>
              <span className="shrink-0 font-mono text-[11px]">
                {file.additions > 0 ? (
                  <span className="text-status-success">+{file.additions}</span>
                ) : null}
                {file.additions > 0 && file.deletions > 0 ? ' ' : null}
                {file.deletions > 0 ? (
                  <span className="text-destructive">-{file.deletions}</span>
                ) : null}
              </span>
            </button>
          )
        })}
        {remaining > 0 ? (
          <button
            type="button"
            onClick={onOpenAllDiff}
            className="flex min-h-7 w-full items-center rounded-md px-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            {t('pullRequestTab.side.moreFiles', '+{{count}} more files', { count: remaining })}
          </button>
        ) : null}
      </div>
    </div>
  )
}

export function PullRequestTabSwitcherRow({
  activeTab,
  showDiffTab,
  fileCount,
  canReview,
  reviewUrl,
  mergeActions,
  onTabChange
}: {
  activeTab: 'overview' | 'diff'
  showDiffTab: boolean
  fileCount: number
  canReview: boolean
  reviewUrl: string
  mergeActions: React.ReactNode
  onTabChange: (tab: 'overview' | 'diff') => void
}): React.JSX.Element {
  const t = useTranslate()
  const reviewOnGitHubLabel = t(
    'auto.components.PullRequestPage.reviewOnGitHub',
    'Review on GitHub'
  )
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-4 py-2">
      <div
        role="tablist"
        aria-label={t('pullRequestTab.views', 'Pull request views')}
        className="flex items-center gap-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'overview'}
          onClick={() => onTabChange('overview')}
          className={cn(
            'inline-flex h-7 items-center rounded-full px-3 text-xs font-medium transition-colors',
            activeTab === 'overview'
              ? 'bg-accent text-foreground'
              : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
          )}
        >
          {t('pullRequestTab.overview', 'Overview')}
        </button>
        {showDiffTab ? (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'diff'}
            onClick={() => onTabChange('diff')}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors',
              activeTab === 'diff'
                ? 'bg-accent text-foreground'
                : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
            )}
          >
            <span>{t('pullRequestTab.diff', 'Diff')}</span>
            {fileCount > 0 ? (
              <span className="font-mono text-[11px] text-muted-foreground">
                {fileCount > 999 ? '999+' : fileCount}
              </span>
            ) : null}
          </button>
        ) : null}
      </div>
      <div className="flex-1" />
      <div className="flex shrink-0 items-center gap-1.5">
        {mergeActions}
        {canReview ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="toolbar"
                onClick={(event) => openAppHttpLink(reviewUrl, { event, destination: 'system' })}
                aria-label={reviewOnGitHubLabel}
              >
                <MessageSquareText className="size-3.5" />
                <span className="hidden @[860px]:inline">
                  {t('auto.components.PullRequestPage.review', 'Review')}
                </span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {reviewOnGitHubLabel}
            </TooltipContent>
          </Tooltip>
        ) : null}
      </div>
    </div>
  )
}

export function PullRequestTabDiffPane({
  workItem,
  files,
  filesUnavailable,
  detailsPending,
  detailsLoaded,
  comments,
  repoPath,
  repoId,
  sourceContext,
  headSha,
  baseSha,
  pendingViewedPaths,
  scrollToFilePath,
  onScrollToFileHandled,
  onRetry,
  onCommentAdded,
  onViewedChange
}: {
  workItem: GitHubWorkItem
  files: GitHubPRFile[]
  filesUnavailable: boolean
  detailsPending: boolean
  detailsLoaded: boolean
  comments: PRComment[]
  repoPath: string
  repoId: string
  sourceContext?: TaskSourceContext | null
  headSha?: string
  baseSha?: string
  pendingViewedPaths: ReadonlySet<string>
  scrollToFilePath: string | null
  onScrollToFileHandled: () => void
  onRetry: () => void
  onCommentAdded: (comment: PRComment) => void
  onViewedChange: (path: string, viewed: boolean) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="@container min-h-0 flex-1 overflow-hidden border-t border-border/50">
      {detailsPending && files.length === 0 ? (
        <PRFilesLoading />
      ) : filesUnavailable && files.length === 0 ? (
        <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
          <div className="text-xs text-muted-foreground">
            {t('auto.components.PullRequestPage.filesUnavailable', "Couldn't load changed files.")}
          </div>
          <Button variant="outline" size="toolbar" onClick={onRetry}>
            <RefreshCw className="size-3.5" />
            {t('auto.components.PullRequestPage.filesRetry', 'Retry')}
          </Button>
        </div>
      ) : files.length === 0 && !detailsLoaded ? (
        <div className="px-6 py-10 text-center text-xs text-muted-foreground">
          {t(
            'auto.components.sidebar.worktreeCardPrDisplay.prDetailsUnavailable',
            'PR details unavailable'
          )}
        </div>
      ) : files.length === 0 ? (
        <div className="px-6 py-10 text-center text-xs text-muted-foreground">
          {t('auto.components.PullRequestPage.6ad2c1ab9c', 'No files changed.')}
        </div>
      ) : (
        <PRFilesCombinedDiffViewer
          files={files}
          comments={comments}
          repoPath={repoPath}
          repoId={repoId}
          sourceContext={sourceContext}
          prNumber={workItem.number}
          prRepo={resolvePullRequestRepo(workItem, undefined)}
          prUrl={workItem.url}
          headSha={headSha ?? workItem.headSha}
          baseSha={baseSha}
          pendingViewedPaths={pendingViewedPaths}
          scrollToFilePath={scrollToFilePath}
          onScrollToFileHandled={onScrollToFileHandled}
          onCommentAdded={onCommentAdded}
          onViewedChange={onViewedChange}
        />
      )}
    </div>
  )
}
