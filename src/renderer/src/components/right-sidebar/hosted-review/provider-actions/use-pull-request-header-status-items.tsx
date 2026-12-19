import React, { useEffect, useRef } from 'react'
import {
  GitPullRequestArrow,
  GitPullRequestClosed,
  GitPullRequestDraft,
  RotateCw
} from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { HostedReviewAccess } from '@/runtime/source-control/reviews/hosted-review-properties-client'
import type { HostedReviewActionModel } from './HostedReviewActions'
import type { HostedReviewActionInfo } from './use-hosted-review-actions'
import {
  pullRequestHeaderStatusItems,
  pullRequestStatusMenuTarget,
  type PullRequestStatusMenuItem
} from './pull-request-status-change'
import {
  trackPullRequestPageAction,
  usePullRequestSurface,
  type PullRequestPageAction
} from '../../checks-panel/pull-request-sidebar-telemetry'

export type PullRequestHeaderAccess = {
  access: HostedReviewAccess | null
  error: boolean
  loading?: boolean
  reload: () => void
}

const ICONS = {
  draft: GitPullRequestDraft,
  close: GitPullRequestClosed,
  reopen: GitPullRequestArrow,
  ready: GitPullRequestArrow
} as const

const ACTION_BY_STATUS_ITEM: Record<PullRequestStatusMenuItem, PullRequestPageAction> = {
  draft: 'convert_to_draft',
  close: 'close',
  reopen: 'reopen',
  ready: 'mark_ready'
}

/** Draft, close and reopen as menu items for the PR button's menus; Retry stands in when access failed. */
export function usePullRequestHeaderStatusItems(
  review: Pick<HostedReviewActionInfo, 'state' | 'provider'>,
  actions: HostedReviewActionModel,
  access: PullRequestHeaderAccess | null,
  placement: 'header' | 'overflow_menu' = 'header'
): React.ReactNode[] {
  const t = useTranslate()
  const surface = usePullRequestSurface()
  const items = pullRequestHeaderStatusItems(review.state, access?.access ?? null)
  // A toast's Retry runs after later renders, so it checks the live state, not this render's.
  const liveRef = useRef({ items, state: review.state })
  useEffect(() => {
    liveRef.current = { items, state: review.state }
  })
  const disabled =
    actions.merging ||
    actions.writing ||
    actions.readying ||
    actions.stateUpdating !== null ||
    actions.statusPending !== null
  const label = (item: PullRequestStatusMenuItem) =>
    item === 'close'
      ? t('auto.components.right.sidebar.HostedReviewActions.closeReview', 'Close {{review}}', {
          review: actions.reviewLabel
        })
      : item === 'reopen'
        ? t('pullRequestSidebar.reopenReview', 'Reopen {{review}}', { review: actions.reviewLabel })
        : t('pullRequestSidebar.convertToDraft', 'Convert to draft')
  const select = (item: PullRequestStatusMenuItem) => {
    trackPullRequestPageAction({
      surface,
      provider: review.provider,
      action: ACTION_BY_STATUS_ITEM[item],
      placement
    })
    const target = pullRequestStatusMenuTarget(item)
    const stillAllowed = () =>
      liveRef.current.items.includes(item) && liveRef.current.state !== target
    void actions.handleSetStatus(target, stillAllowed)
  }
  const rendered = items.map((item) => {
    const Icon = ICONS[item]
    return (
      <DropdownMenuItem
        key={item}
        variant={item === 'close' ? 'destructive' : 'default'}
        disabled={disabled}
        onSelect={() => select(item)}
      >
        <Icon className="size-3.5" />
        {label(item)}
      </DropdownMenuItem>
    )
  })
  if (rendered.length === 0 && access?.error && review.state !== 'merged') {
    return [
      <DropdownMenuItem key="retry" onSelect={access.reload}>
        <RotateCw className="size-3.5" />
        {t('pullRequestSidebar.retry', 'Retry')}
      </DropdownMenuItem>
    ]
  }
  return rendered
}
