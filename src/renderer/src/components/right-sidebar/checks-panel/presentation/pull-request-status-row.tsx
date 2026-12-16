import React, { useEffect, useRef } from 'react'
import { Check, LoaderCircle, RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  HostedReviewInfo,
  HostedReviewState
} from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { HostedReviewActionModel } from '../../hosted-review/provider-actions/HostedReviewActions'
import {
  pullRequestStatusMenuItems,
  pullRequestStatusMenuTarget,
  type PullRequestStatusMenuItem
} from '../../hosted-review/provider-actions/pull-request-status-change'
import type { HostedReviewAccess } from '../review-data/use-hosted-review-access'
import { getPullRequestStateIcon } from './pull-request-state-icon'

const SPIN = 'size-3.5 animate-spin motion-reduce:animate-none text-muted-foreground'
const TRIGGER =
  '-mx-1.5 inline-flex h-6 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-foreground hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none'

function statusWord(state: HostedReviewState, t: Translate): string {
  return state === 'draft'
    ? t('pullRequestSidebar.statusDraft', 'Draft')
    : state === 'open'
      ? t('pullRequestSidebar.readyForReview', 'Ready for review')
      : state === 'closed'
        ? t('pullRequestSidebar.statusClosed', 'Closed')
        : t('pullRequestSidebar.statusMerged', 'Merged')
}

export function PullRequestStatusRow({
  review,
  actions,
  access,
  accessError,
  onRetryAccess
}: {
  review: Pick<HostedReviewInfo, 'provider' | 'state'>
  actions: HostedReviewActionModel | null
  access: HostedReviewAccess | null
  accessError: boolean
  onRetryAccess: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const pending = actions?.statusPending ?? null
  const shown = pending ?? review.state
  const [Icon, tone] = getPullRequestStateIcon(shown, review.provider)
  const items = actions ? pullRequestStatusMenuItems(review.state, access) : []
  const liveRef = useRef({ items, state: review.state })
  useEffect(() => {
    liveRef.current = { items, state: review.state }
  })
  const busy = Boolean(
    actions &&
    (pending || actions.writing || actions.merging || actions.readying || actions.stateUpdating)
  )
  const word = (
    <>
      <span className="truncate">{statusWord(shown, t)}</span>
      {pending && <LoaderCircle className={SPIN} />}
    </>
  )
  const label = t('pullRequestSidebar.statusLabel', 'Status')
  const reviewLabel = actions?.reviewLabel ?? ''
  const itemLabel = (item: PullRequestStatusMenuItem) =>
    item === 'close'
      ? t('auto.components.right.sidebar.HostedReviewActions.closeReview', 'Close {{review}}', {
          review: reviewLabel
        })
      : item === 'reopen'
        ? t('pullRequestSidebar.reopenReview', 'Reopen {{review}}', { review: reviewLabel })
        : statusWord(item === 'draft' ? 'draft' : 'open', t)
  const select = (item: PullRequestStatusMenuItem) => {
    const target = pullRequestStatusMenuTarget(item)
    if (target !== review.state) {
      // A Retry after the read already moved the review there would only repeat the write.
      const stillAllowed = () =>
        liveRef.current.items.includes(item) && liveRef.current.state !== target
      void actions?.handleSetStatus(target, stillAllowed)
    }
  }
  const renderItem = (item: PullRequestStatusMenuItem) => {
    const target = pullRequestStatusMenuTarget(item)
    const [ItemIcon, itemTone] = getPullRequestStateIcon(target, review.provider)
    return (
      <DropdownMenuItem key={item} onSelect={() => select(item)}>
        <ItemIcon className={cn('size-3.5', item === 'close' ? 'text-destructive' : itemTone)} />
        <span className="min-w-0 flex-1 truncate">{itemLabel(item)}</span>
        {(item === 'draft' || item === 'ready') && target === review.state && (
          <Check className="size-3.5 text-muted-foreground" />
        )}
      </DropdownMenuItem>
    )
  }
  const readiness = items.filter((i) => i === 'draft' || i === 'ready')
  const state = items.filter((i) => i === 'close' || i === 'reopen')
  return (
    <div className="flex min-h-[34px] items-center gap-2.5 px-2 py-1 text-xs">
      <span
        className="flex w-4 shrink-0 items-center justify-center"
        aria-label={label}
        title={label}
      >
        <Icon className={cn('size-3.5', tone)} />
      </span>
      {items.length > 0 ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild disabled={busy}>
            <button
              type="button"
              className={TRIGGER}
              aria-label={`${label}: ${statusWord(shown, t)}`}
            >
              {word}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" sideOffset={4} className="w-52">
            {readiness.map(renderItem)}
            {readiness.length > 0 && state.length > 0 && <DropdownMenuSeparator />}
            {state.map(renderItem)}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <span className="inline-flex h-6 min-w-0 items-center gap-1.5 text-foreground">{word}</span>
      )}
      {accessError && review.state !== 'merged' && (
        <Button type="button" variant="ghost" size="xs" onClick={onRetryAccess}>
          <RotateCw className="size-3" />
          {t('pullRequestSidebar.retry', 'Retry')}
        </Button>
      )}
    </div>
  )
}
