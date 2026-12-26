import React from 'react'
import { Copy, Ellipsis, GitMerge, Link, RefreshCw } from 'lucide-react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { copyLinkText } from '@/lib/clipboard/copy-link-text'
import {
  getTerminalUrlOrcaBrowserHint,
  getTerminalUrlSystemBrowserHint
} from '../../../terminal-pane/links/terminal-link-open-hints'
import type { HostedReviewInfo as ChecksPanelReview } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { ChecksPanelHostedReviewModifierDestination } from '../review-actions/checks-panel-hosted-review-click-routing'
import {
  localizedHostedReviewCopy,
  resolveSupportedHostedReviewCopyProvider
} from '@/i18n/hosted-review-localized-copy'
import { useTranslate } from '@/i18n/use-translate'
import { PullRequestIcon, prStateColor } from './check-presentation'
import { HostedReviewUnlinkMenuItem } from '@/components/source-control/HostedReviewUnlinkMenuItem'

type ChecksPanelReviewHeaderProps = {
  review: ChecksPanelReview
  isRefreshing: boolean
  canUnlinkReview: boolean
  canLinkAnotherReview: boolean
  modifierHintDestination: ChecksPanelHostedReviewModifierDestination
  onRefresh: () => void
  onOpenReview: (event: React.MouseEvent<HTMLButtonElement>) => void
  onUnlinkReview: () => void
  onLinkAnotherReview: () => void
}

export function ChecksPanelReviewHeader({
  review,
  isRefreshing,
  canUnlinkReview,
  canLinkAnotherReview,
  modifierHintDestination,
  onRefresh,
  onOpenReview,
  onUnlinkReview,
  onLinkAnotherReview
}: ChecksPanelReviewHeaderProps): React.JSX.Element {
  const t = useTranslate()
  const reviewNumberLabel = review.provider === 'gitlab' ? `!${review.number}` : `#${review.number}`
  const ReviewIcon = review.provider === 'gitlab' ? GitMerge : PullRequestIcon
  const { providerName: reviewHostLabel, shortLabel: reviewShortLabel } = localizedHostedReviewCopy(
    resolveSupportedHostedReviewCopyProvider(review.provider),
    t
  )
  const moreActionsLabel =
    review.provider === 'gitlab'
      ? t('auto.components.right.sidebar.ChecksPanel.gitlabMoreActions', 'More MR actions')
      : t('auto.components.right.sidebar.ChecksPanel.653c105ecc', 'More PR actions')
  const openTitle = t(
    'auto.components.right.sidebar.ChecksPanel.5c88c6db07',
    'Open on {{value0}}',
    { value0: reviewHostLabel }
  )
  const modifierHint =
    modifierHintDestination === 'system-browser'
      ? getTerminalUrlSystemBrowserHint()
      : modifierHintDestination === 'orca'
        ? getTerminalUrlOrcaBrowserHint()
        : null
  const title = modifierHint ? `${openTitle}. ${modifierHint}` : openTitle
  const copyLinkLabel = t('checksPanel.copyReviewLink', 'Copy review link')

  return (
    <div className="flex items-center gap-1.5">
      <ReviewIcon className="size-4 text-muted-foreground shrink-0" />
      <button
        type="button"
        className="shrink-0 rounded px-0.5 text-[12px] font-semibold text-foreground underline decoration-border underline-offset-2 hover:text-foreground hover:decoration-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        title={title}
        onClick={onOpenReview}
      >
        {reviewNumberLabel}
      </button>
      {review.url && !isWebClientLocation() && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={copyLinkLabel}
              onClick={() =>
                void copyLinkText(review.url, t('checksPanel.reviewLinkCopied', 'Link copied'))
              }
            >
              <Copy className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {copyLinkLabel}
          </TooltipContent>
        </Tooltip>
      )}
      <span
        className={cn(
          'truncate text-[9px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded border',
          prStateColor(review.state)
        )}
      >
        {review.state}
      </span>
      <button
        className="ml-auto shrink-0 cursor-pointer rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-50"
        title={t('auto.components.right.sidebar.ChecksPanel.7f4489f370', 'Refresh')}
        onClick={onRefresh}
        disabled={isRefreshing}
      >
        <RefreshCw className={cn('size-3.5', isRefreshing && 'animate-spin')} />
      </button>
      {(canUnlinkReview || canLinkAnotherReview) && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={moreActionsLabel}
              title={moreActionsLabel}
              className="text-muted-foreground hover:text-foreground"
            >
              <Ellipsis className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <HostedReviewUnlinkMenuItem
              reviewLabel={reviewShortLabel}
              reviewIdentifier={reviewNumberLabel}
              providerLabel={reviewHostLabel}
              disabled={!canUnlinkReview}
              onSelect={onUnlinkReview}
            />
            {canLinkAnotherReview && (
              <DropdownMenuItem onSelect={onLinkAnotherReview}>
                <Link className="size-3.5" />
                {review.provider === 'gitlab'
                  ? t(
                      'auto.components.right.sidebar.ChecksPanel.gitlabLinkAnother',
                      'Link another MR'
                    )
                  : t('auto.components.right.sidebar.ChecksPanel.07871c0589', 'Link another PR')}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}
