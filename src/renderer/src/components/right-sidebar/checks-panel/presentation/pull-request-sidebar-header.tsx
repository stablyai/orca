import React from 'react'
import {
  ArrowLeft,
  Check,
  Copy,
  Ellipsis,
  ExternalLink,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Link,
  LoaderCircle,
  Pencil,
  RefreshCw,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import { formatRelativeTime } from '@/components/github/work-item-state-presentation'
import { HostedReviewUnlinkMenuItem } from '@/components/source-control/HostedReviewUnlinkMenuItem'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { parseGitHubItemRepository } from '../../../../../../shared/github/work-items/work-item-target'
import type { HostedReviewInfo as ChecksPanelReview } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  getTerminalUrlOrcaBrowserHint,
  getTerminalUrlSystemBrowserHint
} from '../../../terminal-pane/links/terminal-link-open-hints'
import { resolveChecksPanelHostedReviewModifierDestination } from '../review-actions/checks-panel-hosted-review-click-routing'
import type { ChecksPanelActiveContentModel } from './active-content-props'

export type PullRequestSidebarHeaderProps = {
  review: ChecksPanelReview
  model: Omit<ChecksPanelActiveContentModel, 'titleInputRef'>
  titleInputRef: React.RefObject<HTMLInputElement | null>
  isClosingReview?: boolean
  onCloseReview?: () => void
  onBack?: () => void
  hideLinkActions?: boolean
  children?: React.ReactNode
}

const STATE_INFO = {
  merged: { Icon: GitMerge, tone: 'text-purple-600 dark:text-purple-400' },
  closed: { Icon: GitPullRequestClosed, tone: 'text-destructive' },
  draft: { Icon: GitPullRequestDraft, tone: 'text-muted-foreground' },
  open: { Icon: GitPullRequest, tone: 'text-status-success' }
} as const

function getReviewRepoSlug(review: ChecksPanelReview): string | null {
  if (review.githubRepository) {
    return `${review.githubRepository.owner}/${review.githubRepository.repo}`
  }
  const parsed =
    review.gitlabProject?.path ?? (review.url ? parseGitHubItemRepository(review.url) : null)
  return typeof parsed === 'string' ? parsed : parsed ? `${parsed.owner}/${parsed.repo}` : null
}

export function PullRequestSidebarHeader({
  titleInputRef,
  ...props
}: PullRequestSidebarHeaderProps): React.JSX.Element {
  const { review, model, onCloseReview } = props
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const cachedPair = useAppStoreKeyWhen(
    Boolean(model.repo && model.pr),
    'workItemsCache',
    (cache) => {
      for (const e of Object.values(cache)) {
        const m = e.data?.find(
          (i) => i.type === 'pr' && i.repoId === model.repo?.id && i.number === model.pr?.number
        )
        if (m?.author) {
          return `${m.author}\0${m.authorAvatarUrl ?? ''}`
        }
      }
      return null
    },
    null
  )
  const [author, authorAvatarUrl] = cachedPair ? cachedPair.split('\0') : [null, null]
  const isGitLab = review.provider === 'gitlab'
  const [numberLabel, hostLabel, shortLabel] = isGitLab
    ? [`!${review.number}`, 'GitLab', 'MR']
    : [`#${review.number}`, 'GitHub', 'PR']
  const repoSlug = getReviewRepoSlug(review)
  const { Icon: BaseIcon, tone } = STATE_INFO[review.state]
  const StateIcon = review.state === 'open' && isGitLab ? GitMerge : BaseIcon
  const moreLabel = isGitLab
    ? t('auto.components.right.sidebar.ChecksPanel.gitlabMoreActions', 'More MR actions')
    : t('auto.components.right.sidebar.ChecksPanel.653c105ecc', 'More PR actions')
  const openLabel = t(
    'auto.components.right.sidebar.ChecksPanel.5c88c6db07',
    'Open on {{value0}}',
    { value0: hostLabel }
  )
  const modDest = resolveChecksPanelHostedReviewModifierDestination(
    model.settings,
    Boolean(model.activeWorktreeId)
  )
  const modifierHint =
    modDest === 'system-browser'
      ? getTerminalUrlSystemBrowserHint()
      : modDest === 'orca'
        ? getTerminalUrlOrcaBrowserHint()
        : null
  const relTime = review.updatedAt ? formatRelativeTime(review.updatedAt, intlLocale) : null
  const ageText = !relTime
    ? null
    : review.state === 'merged'
      ? author
        ? t('pullRequestSidebar.mergedAge', 'merged {{time}}', { time: relTime })
        : t('pullRequestSidebar.mergedAgeCapitalized', 'Merged {{time}}', { time: relTime })
      : author
        ? relTime
        : t('pullRequestSidebar.updatedAge', 'Updated {{time}}', { time: relTime })
  const handleCopyLink = () => {
    if (review.url) {
      void window.api.ui
        .writeClipboardText(review.url)
        .then(() => toast.success(t('pullRequestSidebar.linkCopied', 'Link copied')))
        .catch(() => toast.error(t('pullRequestSidebar.copyLinkFailed', 'Could not copy link')))
    }
  }
  const spinner = <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" />

  return (
    <div className="flex flex-col px-4 pt-[13px] pb-[14px]">
      <div className="flex min-h-[22px] items-center gap-[5px] text-xs">
        {props.onBack && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="-ml-1 size-[22px] text-muted-foreground hover:text-foreground"
            aria-label={t('pullRequestSidebar.backToList', 'Back to pull requests')}
            onClick={props.onBack}
          >
            <ArrowLeft className="size-3.5" />
          </Button>
        )}
        <button
          type="button"
          className="-ml-[3px] inline-flex min-w-0 cursor-pointer items-center gap-[5px] rounded px-[3px] py-px text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          title={modifierHint ? `${openLabel}. ${modifierHint}` : openLabel}
          onClick={model.handleOpenPR}
        >
          <StateIcon className={cn('size-[13px] shrink-0', tone)} />
          {repoSlug && <span className="truncate">{repoSlug}</span>}
          <span className={cn('shrink-0 font-medium tabular-nums', tone)}>{numberLabel}</span>
        </button>
        <span className="flex-1" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={moreLabel}
              title={moreLabel}
              className="text-muted-foreground hover:text-foreground"
            >
              <Ellipsis className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem
              disabled={model.isRefreshing}
              onSelect={() => void model.handleRefresh()}
            >
              <RefreshCw
                className={cn(
                  'size-3.5',
                  model.isRefreshing && 'animate-spin motion-reduce:animate-none'
                )}
              />
              {t('auto.components.right.sidebar.ChecksPanel.7f4489f370', 'Refresh')}
            </DropdownMenuItem>
            {review.url && (
              <>
                <DropdownMenuItem onSelect={() => model.handleOpenPR()}>
                  <ExternalLink className="size-3.5" />
                  {openLabel}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={handleCopyLink}>
                  <Copy className="size-3.5" />
                  {t('pullRequestSidebar.copyLink', 'Copy link')}
                </DropdownMenuItem>
              </>
            )}
            {!props.hideLinkActions && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={model.handleLinkAnotherReview}>
                  <Link className="size-3.5" />
                  {isGitLab
                    ? t(
                        'auto.components.right.sidebar.ChecksPanel.gitlabLinkAnother',
                        'Link another MR'
                      )
                    : t('auto.components.right.sidebar.ChecksPanel.07871c0589', 'Link another PR')}
                </DropdownMenuItem>
                <HostedReviewUnlinkMenuItem
                  reviewLabel={shortLabel}
                  reviewIdentifier={numberLabel}
                  providerLabel={hostLabel}
                  disabled={review.provider !== 'github' && model.linkedGitLabMR === null}
                  onSelect={model.handleUnlinkReview}
                />
              </>
            )}
            {onCloseReview && (review.state === 'open' || review.state === 'draft') && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  disabled={Boolean(props.isClosingReview)}
                  onSelect={onCloseReview}
                >
                  <GitPullRequestClosed className="size-3.5" />
                  {t(
                    'auto.components.right.sidebar.HostedReviewActions.closeReview',
                    'Close {{review}}',
                    {
                      review: shortLabel
                    }
                  )}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {model.editingTitle ? (
        <div className="mt-1.5 flex items-center gap-1">
          <ImeInput
            ref={titleInputRef}
            className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-[13px] font-medium text-foreground outline-none focus:ring-1 focus:ring-ring"
            value={model.titleDraft}
            onChange={(e) => model.setTitleDraft(e.target.value)}
            onKeyDown={model.handleTitleKeyDown}
            disabled={model.titleSaving}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="text-status-success"
            aria-label={t('auto.components.right.sidebar.ChecksPanel.2ab7fd4b6d', 'Save')}
            onClick={() => void model.handleSaveTitle()}
            disabled={model.titleSaving}
          >
            {model.titleSaving ? spinner : <Check className="size-3.5" />}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="text-muted-foreground"
            aria-label={t('auto.components.right.sidebar.ChecksPanel.058039787c', 'Cancel')}
            onClick={model.handleCancelEdit}
            disabled={model.titleSaving}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      ) : (
        <button
          type="button"
          className="group/title -mx-1 mt-1.5 flex cursor-pointer items-start gap-1.5 rounded-[5px] px-1 py-0.5 text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          title={t('pullRequestSidebar.editTitle', 'Click to edit title')}
          onClick={model.handleStartEdit}
        >
          <span className="min-w-0 flex-1 break-words text-[15.5px] font-semibold leading-[1.32] tracking-[-0.015em] text-foreground">
            {review.title}
          </span>
          <Pencil className="mt-[3px] size-3 shrink-0 text-muted-foreground/60 transition-opacity can-hover:opacity-0 group-hover/title:opacity-100" />
        </button>
      )}
      {(author || ageText) && (
        <div className="mt-[7px] flex items-center gap-1.5 text-xs text-muted-foreground">
          {author && (
            <>
              <GitHubUserAvatar
                login={author}
                avatarUrl={authorAvatarUrl || null}
                title={author}
                className="size-[18px] text-[9px]"
              />
              <span className="truncate font-medium text-foreground/85">{author}</span>
            </>
          )}
          {author && ageText && <span className="text-muted-foreground/60">·</span>}
          {ageText && <span className="shrink-0">{ageText}</span>}
        </div>
      )}
      {props.children}
    </div>
  )
}
