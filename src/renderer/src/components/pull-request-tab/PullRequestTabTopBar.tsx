import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronRight,
  Copy,
  Ellipsis,
  ExternalLink,
  GitMerge,
  GitPullRequest,
  Link,
  Link2,
  RefreshCw,
  Tag,
  UserPlus
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { HostedReviewUnlinkMenuItem } from '@/components/source-control/HostedReviewUnlinkMenuItem'
import { PRAssigneesPanel } from '@/components/github/PRAssigneesPanel'
import {
  getTerminalUrlOrcaBrowserHint,
  getTerminalUrlSystemBrowserHint
} from '@/components/terminal-pane/links/terminal-link-open-hints'
import type { ChecksPanelHostedReviewModifierDestination } from '@/components/right-sidebar/checks-panel/review-actions/checks-panel-hosted-review-click-routing'
import type { HostedReviewInfo } from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { toast } from 'sonner'
import { PullRequestTabLabelsPicker } from './PullRequestTabDiffAndPickers'
import { ReviewStateIcon } from './review-state-icon'

export type PullRequestTabGitHubPickerContext = {
  item: GitHubWorkItem
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  localLabels: string[]
  onLabelsChange: (labels: string[]) => void
  onMutated: () => void
}

export function PullRequestTabTopBar({
  review,
  isRefreshing,
  canUnlinkReview,
  modifierHintDestination,
  linkedIssueLabel,
  diffStats,
  githubPickerContext,
  onRefresh,
  onOpenReview,
  onUnlinkReview,
  onLinkAnotherReview
}: {
  review: HostedReviewInfo
  isRefreshing: boolean
  canUnlinkReview: boolean
  modifierHintDestination: ChecksPanelHostedReviewModifierDestination
  linkedIssueLabel?: string | null
  diffStats?: { additions: number; deletions: number } | null
  githubPickerContext?: PullRequestTabGitHubPickerContext | null
  onRefresh: () => void
  onOpenReview: (event: React.MouseEvent<HTMLElement>) => void
  onUnlinkReview: () => void
  onLinkAnotherReview: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  const [pickerState, setPickerState] = useState<{
    reviewKey: string
    picker: 'assignees' | 'labels' | null
  }>({ reviewKey: `${review.provider}:${review.number}:${review.url}`, picker: null })
  const openingPickerRef = useRef(false)
  const currentReviewKey = `${review.provider}:${review.number}:${review.url}`
  if (pickerState.reviewKey !== currentReviewKey) {
    setPickerState({ reviewKey: currentReviewKey, picker: null })
  }
  const activePicker = pickerState.picker
  const openPicker = (picker: 'assignees' | 'labels') => {
    openingPickerRef.current = true
    setPickerState({ reviewKey: currentReviewKey, picker })
  }
  const copiedTimerRef = useRef<number | null>(null)
  const mountedRef = useRef(true)
  const isGitLab = review.provider === 'gitlab'
  const reviewLabel = isGitLab ? 'MR' : 'PR'
  const reviewNumberLabel = isGitLab ? `!${review.number}` : `#${review.number}`
  const hostLabel = isGitLab ? 'GitLab' : 'GitHub'
  const NumberIcon = isGitLab ? GitMerge : GitPullRequest

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
    }
  }, [])

  const handleCopyLink = useCallback(() => {
    if (!review.url) {
      return
    }
    void window.api.ui.writeClipboardText(review.url).then(
      () => {
        if (!mountedRef.current) {
          return
        }
        if (copiedTimerRef.current !== null) {
          window.clearTimeout(copiedTimerRef.current)
        }
        setCopied(true)
        copiedTimerRef.current = window.setTimeout(() => {
          copiedTimerRef.current = null
          setCopied(false)
        }, 1500)
        toast.success(
          t('pullRequestTab.topBar.linkCopied', '{{host}} link copied', { host: hostLabel })
        )
      },
      () => toast.error(t('pullRequestTab.topBar.copyFailed', 'Could not copy link'))
    )
  }, [hostLabel, review.url, t])

  const openTitle = t(
    'auto.components.right.sidebar.ChecksPanel.5c88c6db07',
    'Open on {{value0}}',
    { value0: hostLabel }
  )
  const modifierHint =
    modifierHintDestination === 'system-browser'
      ? getTerminalUrlSystemBrowserHint()
      : modifierHintDestination === 'orca'
        ? getTerminalUrlOrcaBrowserHint()
        : null
  const openTooltip = modifierHint ? `${openTitle}. ${modifierHint}` : openTitle
  const copyLabel = t('pullRequestTab.topBar.copyLink', 'Copy {{host}} link', { host: hostLabel })
  const moreLabel = isGitLab
    ? t('auto.components.right.sidebar.ChecksPanel.gitlabMoreActions', 'More MR actions')
    : t('auto.components.right.sidebar.ChecksPanel.653c105ecc', 'More PR actions')

  return (
    <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border px-4 text-xs">
      <div className="flex min-w-0 items-center gap-1.5">
        {linkedIssueLabel ? (
          <>
            <span className="hidden shrink-0 font-mono text-muted-foreground @[600px]:inline">
              {linkedIssueLabel}
            </span>
            <ChevronRight className="hidden size-3 shrink-0 text-muted-foreground/60 @[600px]:block" />
          </>
        ) : null}
        <ReviewStateIcon state={review.state} provider={review.provider} />
        <span className="min-w-0 truncate text-foreground">{review.title}</span>
        {diffStats && (diffStats.additions > 0 || diffStats.deletions > 0) ? (
          <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px]">
            {diffStats.additions > 0 ? (
              <span className="text-status-success">+{diffStats.additions}</span>
            ) : null}
            {diffStats.deletions > 0 ? (
              <span className="text-destructive">-{diffStats.deletions}</span>
            ) : null}
          </span>
        ) : null}
        <Popover
          open={activePicker !== null && Boolean(githubPickerContext)}
          onOpenChange={(open) => {
            if (!open) {
              setPickerState({ reviewKey: currentReviewKey, picker: null })
            }
          }}
        >
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <PopoverAnchor asChild>
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={moreLabel}
                  className="shrink-0"
                >
                  <Ellipsis className="size-3.5" />
                </Button>
              </PopoverAnchor>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="w-52"
              onCloseAutoFocus={(event) => {
                if (openingPickerRef.current) {
                  event.preventDefault()
                  openingPickerRef.current = false
                }
              }}
            >
              <DropdownMenuItem disabled={!review.url} onClick={onOpenReview}>
                <ExternalLink className="size-3.5" />
                {openTitle}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!review.url} onSelect={handleCopyLink}>
                <Copy className="size-3.5" />
                {copyLabel}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={isRefreshing} onSelect={onRefresh}>
                <RefreshCw className={cn('size-3.5', isRefreshing && 'animate-spin')} />
                {t('auto.components.right.sidebar.ChecksPanel.7f4489f370', 'Refresh')}
              </DropdownMenuItem>
              {githubPickerContext ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => openPicker('assignees')}>
                    <UserPlus className="size-3.5" />
                    <span className="flex-1">
                      {t('auto.components.GitHubItemDialog.83ac703dda', 'Assignees')}
                    </span>
                    <ChevronRight className="size-3.5 text-muted-foreground" />
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => openPicker('labels')}>
                    <Tag className="size-3.5" />
                    <span className="flex-1">{t('pullRequestTab.more.labels', 'Labels')}</span>
                    <ChevronRight className="size-3.5 text-muted-foreground" />
                  </DropdownMenuItem>
                </>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onLinkAnotherReview}>
                <Link className="size-3.5" />
                {isGitLab
                  ? t(
                      'auto.components.right.sidebar.ChecksPanel.gitlabLinkAnother',
                      'Link another MR'
                    )
                  : t('auto.components.right.sidebar.ChecksPanel.07871c0589', 'Link another PR')}
              </DropdownMenuItem>
              <HostedReviewUnlinkMenuItem
                reviewLabel={reviewLabel}
                reviewIdentifier={reviewNumberLabel}
                providerLabel={hostLabel}
                disabled={!canUnlinkReview}
                onSelect={onUnlinkReview}
              />
            </DropdownMenuContent>
          </DropdownMenu>
          {githubPickerContext ? (
            <PopoverContent tone="menu" align="start" sideOffset={6} className="w-64">
              <div className="p-1">
                {activePicker === 'assignees' ? (
                  <PRAssigneesPanel
                    item={githubPickerContext.item}
                    repoPath={githubPickerContext.repoPath}
                    projectOrigin={undefined}
                    sourceContext={githubPickerContext.sourceContext}
                    onMutated={githubPickerContext.onMutated}
                  />
                ) : activePicker === 'labels' ? (
                  <PullRequestTabLabelsPicker
                    item={githubPickerContext.item}
                    repoPath={githubPickerContext.repoPath}
                    repoId={githubPickerContext.repoId}
                    sourceContext={githubPickerContext.sourceContext}
                    localLabels={githubPickerContext.localLabels}
                    onLabelsChange={githubPickerContext.onLabelsChange}
                    onMutated={githubPickerContext.onMutated}
                  />
                ) : null}
              </div>
            </PopoverContent>
          ) : null}
        </Popover>
      </div>
      <div className="flex-1" />
      <span className="mr-1 inline-flex shrink-0 items-center gap-1 font-mono text-xs text-muted-foreground">
        <NumberIcon className="size-3" />
        {reviewNumberLabel}
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={copyLabel}
            disabled={!review.url}
            onClick={handleCopyLink}
            className="shrink-0"
          >
            {copied ? (
              <Check className="size-3.5 text-status-success" />
            ) : (
              <Link2 className="size-3.5" />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {copyLabel}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={openTitle}
            disabled={!review.url}
            onClick={onOpenReview}
            className="shrink-0"
          >
            <ExternalLink className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {openTooltip}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
