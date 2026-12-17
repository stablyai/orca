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
  Sparkles,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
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
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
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
import type { PullRequestHeaderOverflowAction } from '../../hosted-review/provider-actions/use-pull-request-header-actions'
import { HostedReviewActionError } from '../../hosted-review/provider-actions/HostedReviewStateActions'
import {
  HeaderActionFitProvider,
  HeaderActionProbe,
  useHeaderActionFit
} from '../../hosted-review/provider-actions/header-action-fit'
import type { ChecksPanelActiveContentModel } from './active-content-props'
import { getPullRequestStateIcon } from './pull-request-state-icon'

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
const TITLE_BOX = '-mx-1 mt-1.5 flex items-start gap-1.5 rounded-[5px] px-1 py-0.5'
const TITLE_TEXT = 'min-w-0 flex-1 break-words text-lg font-semibold leading-snug text-foreground'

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
  titleInputRef: React.RefObject<HTMLTextAreaElement | null>
  author?: string | null
  authorAvatarUrl?: string | null
  onBack?: () => void
  hideLinkActions?: boolean
  inlineActions?: React.ReactNode
  overflowAction?: PullRequestHeaderOverflowAction | null
  actionError?: string | null
}): React.JSX.Element {
  const { review, model, titleInputRef } = props
  const t = useTranslate()
  const { rowRef, onProbe, fit, refreshInMenu, wrapped } = useHeaderActionFit(
    Boolean(props.inlineActions)
  )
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
  const [StateIcon, tone] = getPullRequestStateIcon(review.state, review.provider)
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
  const ageText = formatPullRequestHeaderAge(review.updatedAt, now, t)
  const updatedTs = review.updatedAt ? Date.parse(review.updatedAt) : Number.NaN
  const fullDateTooltip = Number.isFinite(updatedTs)
    ? uiDateTimeFormat(FULL_DATE_OPTIONS, intlLocale).format(new Date(updatedTs))
    : null
  const refreshLabel = t('auto.components.right.sidebar.ChecksPanel.7f4489f370', 'Refresh')
  const hasLinkItems = Boolean(props.overflowAction || review.url || !props.hideLinkActions)
  const editTitleLabel = t('pullRequestSidebar.editTitle', 'Click to edit title')
  const iconBtn = { type: 'button', size: 'icon-xs' } as const
  const SaveIcon = model.titleSaving ? LoaderCircle : Check
  const copyLink = () =>
    void window.api.ui.writeClipboardText(review.url!).then(
      () => toast.success(t('pullRequestSidebar.linkCopied', 'Link copied')),
      () => toast.error(t('pullRequestSidebar.copyLinkFailed', 'Could not copy link'))
    )
  const headerLinkTooltip = [
    repoSlug ? `${repoSlug} ${numberLabel}` : numberLabel,
    hint ? `${openLabel}. ${hint}` : openLabel
  ].join(' · ')
  const actionGroup = (
    <div data-fit-action className="flex shrink-0 items-center gap-1.5">
      <HeaderActionFitProvider fit={fit}>{props.inlineActions}</HeaderActionFitProvider>
    </div>
  )
  return (
    <div className="relative flex flex-col px-4 pt-1">
      <HeaderActionProbe
        onProbe={onProbe}
        icon={<Sparkles className="size-3.5" />}
        label={t('pullRequestSidebar.resolveConflictsWithAi', 'Resolve conflicts with AI')}
        short={t('pullRequestSidebar.resolveConflicts', 'Resolve conflicts')}
      />
      <div ref={rowRef} className="flex min-h-7 items-center gap-2">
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
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="-ml-[3px] inline-flex min-w-fit flex-1 cursor-pointer items-center gap-[5px] rounded px-[3px] py-px text-sm font-normal text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring @[400px]:min-w-0"
                data-fit-link
                aria-label={headerLinkTooltip}
                onClick={model.handleOpenPR}
              >
                <StateIcon className={cn('size-4 shrink-0', tone)} />
                {repoSlug && (
                  <span className="hidden min-w-0 truncate @[400px]:inline">{repoSlug}</span>
                )}
                <span data-fit-number className={cn('shrink-0 font-medium tabular-nums', tone)}>
                  {numberLabel}
                </span>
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
        {!refreshInMenu && (
          <HeaderRefreshButton
            refreshing={model.isRefreshing}
            onRefresh={model.handleRefresh}
            label={refreshLabel}
          />
        )}
        {props.inlineActions && !wrapped && actionGroup}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="icon-toolbar"
              variant="ghost-muted"
              className="shrink-0"
              aria-label={moreLabel}
              title={moreLabel}
            >
              <Ellipsis className="size-3.5" />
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
            {props.overflowAction && (
              <>
                <DropdownMenuItem
                  disabled={props.overflowAction.disabled}
                  onSelect={props.overflowAction.onSelect}
                >
                  {props.overflowAction.icon}
                  {props.overflowAction.label}
                </DropdownMenuItem>
                {props.overflowAction.extraItems}
                {review.url && <DropdownMenuSeparator />}
              </>
            )}
            {review.url && (
              <>
                <DropdownMenuItem onSelect={() => model.handleOpenPR()}>
                  <ExternalLink /> {openLabel}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={copyLink}>
                  <Copy /> {t('pullRequestSidebar.copyLink', 'Copy link')}
                </DropdownMenuItem>
              </>
            )}
            {!props.hideLinkActions && (
              <>
                {(props.overflowAction || review.url) && <DropdownMenuSeparator />}
                <DropdownMenuItem onSelect={model.handleLinkAnotherReview}>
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
                  onSelect={model.handleUnlinkReview}
                />
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {/* Too narrow for #N and the labeled action: the action takes its own line. */}
      {props.inlineActions && wrapped && <div className="mt-1.5 flex">{actionGroup}</div>}
      {/* Edit and read share one box, type and width, so the title wraps the same and nothing moves. */}
      {model.editingTitle ? (
        <div className={cn(TITLE_BOX, 'relative ring-1 ring-ring')}>
          <ImeTextarea
            ref={titleInputRef}
            rows={1}
            aria-label={editTitleLabel}
            className={cn(
              TITLE_TEXT,
              'resize-none overflow-hidden border-0 bg-transparent p-0 outline-none [field-sizing:content]'
            )}
            value={model.titleDraft}
            // A title is one line; pasted line breaks become spaces.
            onChange={(e) => model.setTitleDraft(e.target.value.replace(/[\r\n]+/g, ' '))}
            onKeyDown={model.handleTitleKeyDown}
            disabled={model.titleSaving}
          />
          <span className="size-3 shrink-0" />
          <div className="absolute end-0 top-full z-10 mt-1 flex gap-0.5 rounded-md border border-border bg-popover p-0.5 shadow-sm">
            <Button
              {...iconBtn}
              variant="ghost"
              aria-label={t('auto.components.right.sidebar.ChecksPanel.2ab7fd4b6d', 'Save')}
              onClick={() => void model.handleSaveTitle()}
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
        </div>
      ) : (
        <button
          type="button"
          className={cn(
            TITLE_BOX,
            'group/title cursor-pointer text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
          )}
          title={editTitleLabel}
          onClick={model.handleStartEdit}
        >
          <span className={TITLE_TEXT}>{review.title}</span>
          <Pencil className="mt-1.5 size-3 shrink-0 text-muted-foreground/70 transition-opacity can-hover:opacity-0 group-hover/title:opacity-100" />
        </button>
      )}
      {(props.author || ageText) && (
        <div className="mt-1 flex min-w-0 items-center whitespace-nowrap text-xs">
          {props.author && (
            <>
              <GitHubUserAvatar
                login={props.author}
                avatarUrl={props.authorAvatarUrl ?? null}
                className="size-4 text-3xs"
              />
              <span className="ms-1.5 min-w-0 truncate text-foreground">{props.author}</span>
            </>
          )}
          {props.author && ageText && (
            <span className="shrink-0 whitespace-pre text-muted-foreground"> · </span>
          )}
          {ageText && (
            <time
              dateTime={review.updatedAt}
              title={fullDateTooltip ?? undefined}
              className="shrink-0 text-muted-foreground"
            >
              {ageText}
            </time>
          )}
        </div>
      )}
      {props.actionError && (
        <div className="mt-1.5">
          <HostedReviewActionError message={props.actionError} />
        </div>
      )}
    </div>
  )
}
