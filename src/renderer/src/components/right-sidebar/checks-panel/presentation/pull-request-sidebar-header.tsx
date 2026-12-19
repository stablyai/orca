import React, { useEffect, useState } from 'react'
import {
  ArrowLeft,
  Check,
  Copy,
  Ellipsis,
  ExternalLink,
  Link,
  LoaderCircle,
  Pencil,
  RefreshCw,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { SkeletonBar } from '@/components/ui/skeleton-bar'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import { HostedReviewUnlinkMenuItem } from '@/components/source-control/HostedReviewUnlinkMenuItem'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { useNow } from '@/lib/window-activity/use-now'
import type { CopyTranslate } from '../../../../../../shared/i18n/english-translate'
import { formatPrCommentRelativeTime } from '../../../../../../shared/source-control/review-comments/pr-comment-time'
import { parseGitHubItemRepository } from '../../../../../../shared/github/work-items/work-item-target'
import type { HostedReviewInfo as ChecksPanelReview } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  getTerminalUrlOrcaBrowserHint,
  getTerminalUrlSystemBrowserHint
} from '../../../terminal-pane/links/terminal-link-open-hints'
import { resolveChecksPanelHostedReviewModifierDestination } from '../review-actions/checks-panel-hosted-review-click-routing'
import type { PullRequestHeaderOverflow } from '../../hosted-review/provider-actions/use-pull-request-header-actions'
import { HostedReviewActionError } from '../../hosted-review/provider-actions/HostedReviewStateActions'
import { useHeaderRefreshFit } from '../../hosted-review/provider-actions/header-action-fit'
import type { ChecksPanelActiveContentModel } from './active-content-props'
import { MetaDivider } from './meta-divider'
import { usePullRequestActionTracker } from '../pull-request-sidebar-telemetry'

const MIN_REFRESH_SPIN_MS = 500

/** Icon-only and fixed width, so refreshing never moves the row; a quick refresh still spins visibly. */
function HeaderRefreshButton(p: {
  refreshing: boolean
  onRefresh: () => Promise<void>
  label: string
}) {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (!held) {
      return
    }
    const timer = window.setTimeout(() => setHeld(false), MIN_REFRESH_SPIN_MS)
    return () => window.clearTimeout(timer)
  }, [held])
  const busy = p.refreshing || held
  return (
    <Button
      type="button"
      size="icon-toolbar"
      variant="ghost-muted"
      className="shrink-0"
      data-fit-refresh
      aria-label={p.label}
      title={p.label}
      disabled={busy}
      onClick={() => {
        setHeld(true)
        void p.onRefresh()
      }}
    >
      <RefreshCw className={cn('size-3.5', busy && SPIN)} />
    </Button>
  )
}

const FULL_DATE_OPTIONS: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }
const SPIN = 'animate-spin motion-reduce:animate-none'

export function formatPullRequestHeaderAge(
  iso: string | null | undefined,
  now: number,
  t?: CopyTranslate
): string | null {
  if (!iso) {
    return null
  }
  return formatPrCommentRelativeTime(iso, now, t) || null
}

export function PullRequestSidebarHeader(props: {
  review: ChecksPanelReview
  model: Omit<ChecksPanelActiveContentModel, 'titleInputRef'>
  titleInputRef: React.RefObject<HTMLInputElement | null>
  author?: string | null
  authorAvatarUrl?: string | null
  createdAt?: string | null
  /** Holds the byline's author and age slots while details load, so nothing shifts when they land. */
  detailsLoading?: boolean
  onBack?: () => void
  hideLinkActions?: boolean
  inlineActions?: React.ReactNode
  overflow?: PullRequestHeaderOverflow | null
  actionError?: string | null
}): React.JSX.Element {
  const { review, model, titleInputRef } = props
  const t = useTranslate()
  const trackAction = usePullRequestActionTracker(review.provider)
  const { rowRef, refreshInMenu } = useHeaderRefreshFit()
  const intlLocale = useIntlLocale()
  const now = useNow(60_000)
  const isGitLab = review.provider === 'gitlab'
  const [numberLabel, hostLabel, shortLabel] = isGitLab
    ? [`!${review.number}`, 'GitLab', 'MR']
    : [`#${review.number}`, 'GitHub', 'PR']
  const slugRef =
    review.githubRepository ??
    review.gitlabProject?.path ??
    (review.url ? parseGitHubItemRepository(review.url) : null)
  const repoSlug =
    typeof slugRef === 'string' ? slugRef : slugRef && `${slugRef.owner}/${slugRef.repo}`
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
  const hint =
    modDest &&
    (modDest === 'orca' ? getTerminalUrlOrcaBrowserHint() : getTerminalUrlSystemBrowserHint())
  // The review carries the author on current runtimes, so it shows before details load.
  const author = review.author ?? props.author
  const authorAvatarUrl = review.author ? review.authorAvatarUrl : props.authorAvatarUrl
  // When the PR was opened, as GitHub pairs it with the author.
  const ageText = formatPullRequestHeaderAge(props.createdAt, now, t)
  const createdTs = props.createdAt ? Date.parse(props.createdAt) : Number.NaN
  const fullDateTooltip = Number.isFinite(createdTs)
    ? uiDateTimeFormat(FULL_DATE_OPTIONS, intlLocale).format(new Date(createdTs))
    : null
  const refreshLabel = t('auto.components.right.sidebar.ChecksPanel.7f4489f370', 'Refresh')
  const leading = props.overflow?.leading
  const trailing = props.overflow?.trailing
  const hasLinkItems = Boolean(leading || trailing || review.url || !props.hideLinkActions)
  const MoreIcon = props.overflow?.busy ? LoaderCircle : Ellipsis
  const editTitleLabel = t('pullRequestSidebar.editTitle', 'Click to edit title')
  const iconBtn = { type: 'button', size: 'icon-xs' } as const
  const SaveIcon = model.titleSaving ? LoaderCircle : Check
  const copyLink = () => {
    trackAction('copy_link', 'overflow_menu')
    void window.api.ui.writeClipboardText(review.url!).then(
      () => toast.success(t('pullRequestSidebar.linkCopied', 'Link copied')),
      () => toast.error(t('pullRequestSidebar.copyLinkFailed', 'Could not copy link'))
    )
  }
  const saveTitle = () => {
    const nextTitle = model.titleDraft.trim()
    if (!model.titleSaving && nextTitle && nextTitle !== review.title) {
      trackAction('edit_title', 'header')
    }
    void model.handleSaveTitle()
  }
  const onTitleKeyDown = (e: React.KeyboardEvent) =>
    e.key === 'Enter' ? (e.preventDefault(), saveTitle()) : model.handleTitleKeyDown(e)
  const headerLinkTooltip = [
    repoSlug ? `${repoSlug} ${numberLabel}` : numberLabel,
    hint ? `${openLabel}. ${hint}` : openLabel
  ].join(' | ')
  return (
    <div className="flex flex-col px-4 pt-2 pb-[14px]">
      {model.editingTitle ? (
        <div className="flex items-center gap-1">
          <ImeInput
            ref={titleInputRef}
            aria-label={editTitleLabel}
            className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-[13px] font-medium text-foreground outline-none focus:ring-1 focus:ring-ring"
            value={model.titleDraft}
            onChange={(e) => model.setTitleDraft(e.target.value)}
            onKeyDown={onTitleKeyDown}
            disabled={model.titleSaving}
          />
          <Button
            {...iconBtn}
            variant="ghost"
            aria-label={t('auto.components.right.sidebar.ChecksPanel.2ab7fd4b6d', 'Save')}
            onClick={saveTitle}
            disabled={model.titleSaving}
          >
            <SaveIcon
              className={cn('size-3.5', model.titleSaving ? SPIN : 'text-status-success')}
            />
          </Button>
          <Button
            {...iconBtn}
            variant="ghost-muted"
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
          className="group/title -mx-1 flex cursor-pointer items-start gap-1.5 rounded-[5px] px-1 py-0.5 text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          title={editTitleLabel}
          onClick={model.handleStartEdit}
        >
          <span className="min-w-0 flex-1 break-words text-[15.5px] font-semibold leading-[1.32] tracking-[-0.015em] text-foreground">
            {review.title}
          </span>
          <Pencil className="mt-[3px] size-3 shrink-0 text-muted-foreground/70 transition-opacity can-hover:opacity-0 group-hover/title:opacity-100" />
        </button>
      )}
      <div ref={rowRef} className="mt-1 flex min-h-7 items-center gap-1.5">
        {props.onBack && (
          <Button
            {...iconBtn}
            variant="ghost-muted"
            className="-ml-1 shrink-0"
            aria-label={t('pullRequestSidebar.backToList', 'Back to pull requests')}
            onClick={props.onBack}
          >
            <ArrowLeft className="size-3.5" />
          </Button>
        )}
        <div
          data-fit-byline
          className="flex min-w-0 flex-1 items-center whitespace-nowrap text-xs text-muted-foreground"
        >
          {author ? (
            <>
              <GitHubUserAvatar
                login={author}
                avatarUrl={authorAvatarUrl ?? null}
                className="size-4 shrink-0 text-3xs"
              />
              <span className="ms-1.5 min-w-0 truncate">{author}</span>
              <MetaDivider />
            </>
          ) : (
            props.detailsLoading && (
              <>
                <SkeletonBar tone="muted" shape="circle" className="size-4 shrink-0" />
                <SkeletonBar tone="muted" className="ms-1.5 h-3 w-14 shrink-0" />
                <MetaDivider />
              </>
            )
          )}
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  className="shrink-0 cursor-pointer rounded-[4px] tabular-nums transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  aria-label={headerLinkTooltip}
                  onClick={(e) => (trackAction('open_external', 'header'), model.handleOpenPR(e))}
                >
                  {numberLabel}
                </button>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                align="start"
                sideOffset={4}
                className="max-w-64 break-words"
              >
                {headerLinkTooltip}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
          {ageText ? (
            <>
              <MetaDivider />
              <time
                dateTime={props.createdAt ?? undefined}
                title={fullDateTooltip ?? undefined}
                className="shrink-0"
              >
                {ageText}
              </time>
            </>
          ) : (
            props.detailsLoading && (
              <>
                <MetaDivider />
                <SkeletonBar tone="muted" className="h-3 w-10 shrink-0" />
              </>
            )
          )}
        </div>
        {!refreshInMenu && (
          <HeaderRefreshButton
            refreshing={model.isRefreshing}
            onRefresh={model.handleRefresh}
            label={refreshLabel}
          />
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="icon-toolbar"
              variant="ghost-muted"
              className="shrink-0"
              data-fit-menu
              aria-label={moreLabel}
              title={moreLabel}
            >
              <MoreIcon className={cn('size-3.5', props.overflow?.busy && SPIN)} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52 [&_svg]:size-3.5">
            {refreshInMenu && (
              <>
                <DropdownMenuItem
                  disabled={model.isRefreshing}
                  onSelect={() => void model.handleRefresh()}
                >
                  <RefreshCw /> {refreshLabel}
                </DropdownMenuItem>
                {hasLinkItems && <DropdownMenuSeparator />}
              </>
            )}
            {leading && (
              <>
                {leading}
                {(review.url || !props.hideLinkActions || trailing) && <DropdownMenuSeparator />}
              </>
            )}
            {review.url && (
              <>
                <DropdownMenuItem
                  onSelect={() => (
                    trackAction('open_external', 'overflow_menu'),
                    model.handleOpenPR()
                  )}
                >
                  <ExternalLink /> {openLabel}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={copyLink}>
                  <Copy /> {t('pullRequestSidebar.copyLink', 'Copy link')}
                </DropdownMenuItem>
              </>
            )}
            {!props.hideLinkActions && (
              <>
                {review.url && <DropdownMenuSeparator />}
                <DropdownMenuItem
                  onSelect={() => (
                    trackAction('link_review', 'overflow_menu'),
                    model.handleLinkAnotherReview()
                  )}
                >
                  <Link />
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
                  onSelect={() => (
                    trackAction('unlink_review', 'overflow_menu'),
                    void model.handleUnlinkReview()
                  )}
                />
              </>
            )}
            {trailing && (
              <>
                {(review.url || !props.hideLinkActions) && <DropdownMenuSeparator />}
                {trailing}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {/* Full width under the byline; Delete Workspace and the queue status stay label-sized. */}
      {props.inlineActions && <div className="mt-2 flex">{props.inlineActions}</div>}
      {props.actionError && (
        <div className="mt-1.5">
          <HostedReviewActionError message={props.actionError} />
        </div>
      )}
    </div>
  )
}
