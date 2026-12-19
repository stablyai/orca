import type React from 'react'
import { getProviderChecksOutcome } from '../../../../../../shared/source-control/checks/provider-check-summary'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { ReviewIcon } from '@/components/github/review-status-icon'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { openPullRequestTab } from '@/lib/source-control/review/pull-request-tab'
import { useAppStore } from '@/store/index'
import { useSourceControlScope } from '../panel/worktree-scope'
import {
  toPullRequestOpenProvider,
  trackPullRequestPageOpened
} from '../../checks-panel/pull-request-sidebar-telemetry'

export function hostedReviewLabel(review: Pick<HostedReviewInfo, 'provider' | 'number'>): string {
  return `${review.provider === 'gitlab' ? 'MR' : 'PR'} #${review.number}`
}

export function formatHostedReviewHeaderLabel(
  review: Pick<HostedReviewInfo, 'provider' | 'number' | 'state' | 'status' | 'checksSummary'>,
  t: Translate = translate
): string {
  const label = hostedReviewLabel(review)
  if (review.state === 'draft') {
    return `${label} · ${t('browser.newTab.state.draft', 'Draft')}`
  }
  if (review.state === 'merged') {
    return `${label} · ${t('browser.newTab.state.merged', 'Merged')}`
  }
  if (review.state === 'closed') {
    return `${label} · ${t('browser.newTab.state.closed', 'Closed')}`
  }
  const outcome = review.status
    ? getProviderChecksOutcome(review.checksSummary, review.status)
    : undefined
  if (outcome === 'failure') {
    return `${label} · ${t('browser.newTab.checks.failing', 'Checks failing')}`
  }
  if (outcome === 'pending') {
    return `${label} · ${t('browser.newTab.checks.pending', 'Checks pending')}`
  }
  if (outcome === 'success') {
    return `${label} · ${t('browser.newTab.checks.passing', 'Checks passing')}`
  }
  if (outcome === 'cancelled') {
    return `${label} · ${t('browser.newTab.checks.canceled', 'Checks canceled')}`
  }
  return `${label} · ${t('browser.newTab.state.open', 'Open')}`
}

// Transparent 1px offset + foreground/70 clears >=3:1 on both sidebar and embedded card surfaces without a mismatched ring-offset fill; focus-visible:outline-solid restores outline-style over outline-none in Tailwind v4.
const HOSTED_REVIEW_LINK_CLASS =
  'group inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-xs border-0 bg-transparent p-0 text-left text-[11.5px] font-medium leading-none text-foreground outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-foreground/70'

export function HostedReviewHeaderLink({
  review,
  onOpenHostedReviewInChecks
}: {
  review: HostedReviewInfo
  onOpenHostedReviewInChecks: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const scope = useSourceControlScope()
  const label = hostedReviewLabel(review)
  const accessibleLabel = formatHostedReviewHeaderLabel(review, t)
  const content = (
    <>
      <ReviewIcon review={review} className="size-3 shrink-0" aria-hidden="true" />
      <span className="underline decoration-border underline-offset-2 opacity-80 group-hover:decoration-foreground group-focus-visible:decoration-foreground">
        {label}
      </span>
    </>
  )

  const trigger =
    review.provider === 'github' || review.provider === 'gitlab' ? (
      <button
        type="button"
        className={HOSTED_REVIEW_LINK_CLASS}
        aria-label={accessibleLabel}
        onClick={(e) => {
          e.stopPropagation()
          if (e.altKey || e.metaKey || e.ctrlKey) {
            const targetWorktreeId = scope?.worktreeId ?? useAppStore.getState().activeWorktreeId
            if (
              targetWorktreeId &&
              openPullRequestTab(targetWorktreeId, {
                placementWorkspaceId: scope?.placementWorkspaceId ?? targetWorktreeId,
                telemetrySource: 'source_control_link',
                telemetryProvider: review.provider
              })
            ) {
              return
            }
          }
          trackPullRequestPageOpened({
            surface: scope ? 'folder_sidebar' : 'sidebar',
            source: 'source_control_link',
            has_review: true,
            provider: toPullRequestOpenProvider(review.provider)
          })
          // Keep review details in Orca’s Checks tab.
          onOpenHostedReviewInChecks()
        }}
      >
        {content}
      </button>
    ) : (
      <a
        href={review.url}
        target="_blank"
        rel="noreferrer"
        className={HOSTED_REVIEW_LINK_CLASS}
        aria-label={accessibleLabel}
        onClick={(e) => {
          e.stopPropagation()
          openAppHttpLinkFromAnchor(e)
        }}
      >
        {content}
      </a>
    )

  return (
    <Tooltip>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {accessibleLabel}
      </TooltipContent>
    </Tooltip>
  )
}
