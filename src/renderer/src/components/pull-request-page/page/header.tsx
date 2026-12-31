import React from 'react'
import type { PullRequestPageProps } from '../page-types'
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  Copy,
  ExternalLink,
  FolderKanban,
  GitPullRequestClosed,
  MessageSquareText,
  MoreHorizontal,
  Plus
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { SendToBotMenuItem, TaskStartSplit } from '@/components/bots/send-to-bot/TaskStartSplit'
import { githubSendTarget } from '@/components/bots/send-to-bot/send-task-to-bot-open'
import { useBotsEnabled, useHasReachableBot } from '@/lib/bot-catalog'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import { parseGitHubItemRepository as parseOwnerRepoFromItemUrl } from '#shared/github/work-items/work-item-target'
import { RelativeTimeLabel } from '@/components/relative-time-label'
import { getStateLabel } from '@/components/github/work-item-state-presentation'
import { cn } from '@/lib/class-names'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import { getSolidStateTone } from '../presentation/state-badge'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { PullRequestStateActions } from '../actions/pull-request-state-actions'
import type { GitHubPRViewerReview } from '#shared/github/pull-requests/pr-review-submission'
import { PRSubmitReviewPopover } from '../actions/submit-review-popover'

const branchChip =
  'min-w-0 truncate rounded-md border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[12px] text-foreground'

export function PullRequestPageHeader({
  workItem,
  displayWorkItem,
  backLabel,
  browserActions,
  placeholder,
  onClose,
  onCopyLink,
  hasAttachedWorkspace,
  attachedWorkspaceLabel,
  localState,
  Icon,
  stateActions,
  viewerReview,
  onOpenOrUsePR,
  onUseWorkItem
}: {
  workItem: GitHubWorkItem
  displayWorkItem: GitHubWorkItem | null
  backLabel: string
  browserActions?: PullRequestPageProps['browserActions']
  placeholder: boolean
  onClose: () => void
  onCopyLink: () => void
  hasAttachedWorkspace: boolean
  attachedWorkspaceLabel: string | null
  localState: GitHubWorkItem['state']
  Icon: React.ComponentType<{ className?: string }>
  stateActions: PullRequestStateActions
  viewerReview: GitHubPRViewerReview | undefined
  onOpenOrUsePR?: () => void
  onUseWorkItem: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const hasReachableBot = useHasReachableBot(useBotsEnabled())
  const intlLocale = useIntlLocale()
  const ownerRepo = parseOwnerRepoFromItemUrl(workItem.url)
  const headBranch = workItem.branchName
  const baseBranch = workItem.baseRefName
  const { additions, deletions } = displayWorkItem ?? workItem
  const stateBadgeItem = { ...workItem, state: localState }
  const workspaceLabel = hasAttachedWorkspace
    ? t('auto.components.PullRequestPage.c9e7094a7b', 'Resume workspace')
    : t('auto.components.PullRequestPage.71a3c0f9d2', 'Start workspace')
  const workspaceActionLabel = hasAttachedWorkspace
    ? t('auto.components.PullRequestPage.a459866967', 'Resume workspace attached to PR')
    : t('auto.components.PullRequestPage.25690a3855', 'Start workspace from PR')
  const moreActionsLabel = t('bots.sendTask.moreWorkspaceActions', 'More workspace actions')
  const sendToBot = hasReachableBot ? (
    <SendToBotMenuItem target={githubSendTarget(workItem, 'detail')} />
  ) : null
  const canReview =
    !placeholder &&
    (localState === 'open' || localState === 'draft') &&
    /^https?:\/\//i.test(workItem.url)
  const reviewUrl = `${workItem.url.replace(/\/$/, '')}/files`
  const reviewOnGitHubLabel = t(
    'auto.components.PullRequestPage.reviewOnGitHub',
    'Review on GitHub'
  )
  const canClose = !placeholder && localState !== 'closed' && stateActions.canMutateState

  return (
    <div className="flex-none border-b border-border/60">
      <div className="flex h-11 min-w-0 items-center gap-2 px-6 text-[13px] text-muted-foreground">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-toolbar"
              className="-ml-1.5"
              onClick={onClose}
              aria-label={backLabel}
            >
              <ChevronLeft className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {backLabel}
          </TooltipContent>
        </Tooltip>
        {ownerRepo ? (
          <>
            <span className="min-w-0 truncate @max-lg:hidden">
              {ownerRepo.owner}
              <span className="mx-1 text-muted-foreground/40">/</span>
              <span className="text-foreground">{ownerRepo.repo}</span>
            </span>
            <span className="text-muted-foreground/40 @max-lg:hidden">·</span>
          </>
        ) : null}
        <span className="shrink-0 font-mono">#{workItem.number}</span>
        <span className="min-w-0 flex-1" />
        {canReview && stateActions.canMergeWithRepoContext ? (
          <PRSubmitReviewPopover
            headSha={stateActions.reviewHeadSha}
            pending={stateActions.reviewPending}
            verdictReady={stateActions.verdictReady}
            viewerReview={viewerReview}
            reviewUrl={reviewUrl}
            onSubmit={stateActions.submitReview}
          />
        ) : canReview ? (
          /* Why: with no repo or runtime to send the review through, GitHub's review page is the way in. */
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
                <span className="@max-lg:hidden">
                  {t('auto.components.PullRequestPage.review', 'Review')}
                </span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {reviewOnGitHubLabel}
            </TooltipContent>
          </Tooltip>
        ) : null}
        {onOpenOrUsePR && (
          <>
            {/* Why: the status strip holds the page's one primary action, so these header actions stay outline. */}
            <TaskStartSplit
              variant="outline"
              size="icon-toolbar"
              groupClassName="@max-lg:hidden"
              menuLabel={moreActionsLabel}
              menu={sendToBot}
            >
              <Button
                type="button"
                variant="outline"
                size="toolbar"
                className="@max-lg:hidden"
                onClick={onOpenOrUsePR}
                aria-label={workspaceActionLabel}
              >
                <ArrowRight className="size-3.5" />
                {workspaceLabel}
              </Button>
            </TaskStartSplit>
            {/* Why: at narrow widths the label drops; a workspace icon so it cannot read as "next pull request". */}
            <TaskStartSplit
              variant="ghost"
              size="icon-toolbar"
              className="w-4"
              groupClassName="hidden @max-lg:flex"
              surface="quiet"
              chevronClassName="size-3"
              menuLabel={moreActionsLabel}
              menu={sendToBot}
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-toolbar"
                    className="hidden @max-lg:inline-flex"
                    onClick={onOpenOrUsePR}
                    aria-label={workspaceActionLabel}
                  >
                    <FolderKanban className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={6}>
                  {workspaceLabel}
                </TooltipContent>
              </Tooltip>
            </TaskStartSplit>
          </>
        )}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-toolbar"
              className="-mr-1.5"
              aria-label={t('auto.components.PullRequestPage.moreActions', 'More actions')}
            >
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-48">
            {hasAttachedWorkspace ? (
              <DropdownMenuItem onSelect={onUseWorkItem}>
                <Plus className="size-4" />
                {t('auto.components.PullRequestPage.1a2570e18e', 'Start new workspace')}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onSelect={onCopyLink}>
              <Copy className="size-4" />
              {t('auto.components.PullRequestPage.347034903a', 'Copy GitHub link')}
            </DropdownMenuItem>
            {browserActions ? (
              browserActions.map((action) => (
                <DropdownMenuItem key={action.label} onSelect={() => void action.run()}>
                  <ExternalLink className="size-4" />
                  {action.label}
                </DropdownMenuItem>
              ))
            ) : (
              <DropdownMenuItem onSelect={() => openAppHttpLink(workItem.url)}>
                <ExternalLink className="size-4" />
                {t('auto.components.PullRequestPage.8ecda455a0', 'Open on GitHub')}
              </DropdownMenuItem>
            )}
            {canClose ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  disabled={stateActions.statePending}
                  onSelect={() => stateActions.changeState('closed')}
                >
                  <GitPullRequestClosed className="size-4" />
                  {t('auto.components.PullRequestPage.96d013ed28', 'Close pull request')}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <h1
        className="line-clamp-2 break-words px-6 pt-1 text-[18px] font-semibold leading-snug text-foreground @max-2xl:text-[16px]"
        title={workItem.title}
      >
        {workItem.title}
      </h1>
      {!placeholder && (
        <div className="flex h-[34px] min-w-0 items-center gap-2.5 overflow-hidden whitespace-nowrap px-6 text-[12px] text-muted-foreground">
          <span
            className={cn(
              'inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-2 font-medium',
              getSolidStateTone(stateBadgeItem)
            )}
          >
            <Icon className="size-3" />
            {getStateLabel(stateBadgeItem, t)}
          </span>
          <span className="flex min-w-0 shrink-[3] items-center gap-1.5 @max-lg:hidden">
            {workItem.author ? (
              <GitHubUserAvatar
                login={workItem.author}
                avatarUrl={displayWorkItem?.authorAvatarUrl ?? workItem.authorAvatarUrl}
                className="size-4"
              />
            ) : null}
            <span className="truncate font-medium text-foreground">
              {workItem.author ?? t('auto.components.PullRequestPage.77d9388fb0', 'unknown')}
            </span>
          </span>
          <span className="flex min-w-0 items-center gap-1.5">
            {baseBranch ? (
              <span className={cn(branchChip, 'max-w-[40%] shrink-0')} title={baseBranch}>
                {baseBranch}
              </span>
            ) : (
              <span className="italic">
                {t('auto.components.PullRequestPage.c44b70352b', 'base branch')}
              </span>
            )}
            <ArrowLeft className="size-3.5 shrink-0 text-muted-foreground opacity-70 forced-colors:opacity-100" />
            {headBranch ? (
              <span className={branchChip} title={headBranch}>
                {headBranch}
              </span>
            ) : (
              <span className="italic">
                {t('auto.components.PullRequestPage.00b7b82329', 'head branch')}
              </span>
            )}
          </span>
          <span className="@container/totals min-w-0 flex-1">
            <span className="hidden gap-1 font-medium tabular-nums @min-[30ch]/totals:inline-flex">
              {typeof additions === 'number' && (
                <span className="text-[color:var(--git-decoration-added)]">
                  <span aria-hidden="true">+{additions.toLocaleString(intlLocale)}</span>
                  <span className="sr-only">
                    {t(
                      'auto.components.right.sidebar.source.control.branch.line.total.chip.8a9b97b666',
                      '{{value0}} lines added',
                      { value0: additions }
                    )}
                  </span>
                </span>
              )}
              {typeof deletions === 'number' && (
                <span className="text-[color:var(--git-decoration-deleted)]">
                  <span aria-hidden="true">-{deletions.toLocaleString(intlLocale)}</span>
                  <span className="sr-only">
                    {t(
                      'auto.components.right.sidebar.source.control.branch.line.total.chip.52c366d88d',
                      '{{value0}} lines deleted',
                      { value0: deletions }
                    )}
                  </span>
                </span>
              )}
            </span>
          </span>
          {attachedWorkspaceLabel ? (
            <span className="inline-flex min-w-0 shrink-[4] items-center gap-1.5 @max-2xl:hidden">
              <FolderKanban className="size-3.5 shrink-0" />
              <span className="truncate">{attachedWorkspaceLabel}</span>
            </span>
          ) : null}
          <span className="shrink-0 @max-2xl:hidden">
            <RelativeTimeLabel at={workItem.updatedAt} />
          </span>
        </div>
      )}
    </div>
  )
}
