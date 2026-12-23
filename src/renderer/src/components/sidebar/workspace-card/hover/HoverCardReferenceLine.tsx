import type { MouseEvent, ReactNode } from 'react'
import { handleShimmerAnimationStart } from '@/components/ui/shared-animation-clock'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorkspaceAttachment } from '../../../../../../shared/worktree/types'
import { ReviewChecksIndicator } from '../metadata/WorktreeCardMetadataStatusBadges'
import { ReferenceStateIcon } from '../review/WorktreeCardReferenceRow'
import type { WorkspaceLinkedItemRow } from '../review/workspace-hover-attachments'
import { STALE_REVIEW_SHIMMER } from '../review/worktree-review-presentation'
import { HOVER_CARD_LINE, HOVER_CARD_LINE_ACTION, HoverCardGlyph } from './hover-card-line'
import { getHoverReferenceText, getHoverTaskState } from './hover-references'

function kindAndNumber(type: WorkspaceAttachment['type'], reference: string, t: Translate): string {
  return type === 'issue'
    ? t('sidebar.hoverCard.issue', 'Issue {{reference}}', { reference })
    : type === 'mr'
      ? t('sidebar.hoverCard.mergeRequest', 'Merge request {{reference}}', { reference })
      : t('sidebar.hoverCard.pullRequest', 'Pull request {{reference}}', { reference })
}

/** A linked pull request or issue: its title, then its number with today's check mark. */
export function HoverCardReferenceLine({
  row,
  cardTitle,
  repo,
  actions,
  onOpenLink,
  onManageLinks
}: {
  row: WorkspaceLinkedItemRow
  cardTitle: string | undefined
  repo: Repo | undefined
  actions: ReactNode
  onOpenLink: (url: string, event: MouseEvent) => void
  onManageLinks?: (event: MouseEvent) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { item, url, live } = row
  const stale = row.detail?.stale
  const { title, number, facts } = getHoverReferenceText(row, cardTitle, repo, t)
  const name = title ?? kindAndNumber(item.type, number, t)
  // The link covers its whole line; the marks and the three dots sit above it.
  const nameClassName = cn(
    'line-clamp-2 min-w-0 break-words text-left outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring',
    !title && stale && STALE_REVIEW_SHIMMER
  )
  return (
    <div
      ref={stale ? observeOffscreenAnimation : undefined}
      onAnimationStart={stale ? handleShimmerAnimationStart : undefined}
      className={HOVER_CARD_LINE}
      data-workspace-hover-reference={row.key}
      data-stale={stale || undefined}
    >
      {stale ? (
        <span className="sr-only">{t('workspace.links.lastKnownStatus', 'Last known status')}</span>
      ) : null}
      <HoverCardGlyph>
        <span className="relative z-10 inline-flex">
          <ReferenceStateIcon
            review={live}
            taskState={getHoverTaskState(row, t)}
            kind={item.type}
          />
        </span>
      </HoverCardGlyph>
      <div className={cn('min-w-0 flex-1', !title && 'flex gap-1')}>
        {url ? (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className={nameClassName}
            onClick={(event) => {
              event.stopPropagation()
              onOpenLink(url, event)
            }}
            onAuxClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            {name}
          </a>
        ) : (
          <button
            type="button"
            className={nameClassName}
            disabled={!onManageLinks}
            onClick={onManageLinks}
            onKeyDown={(event) => event.stopPropagation()}
          >
            {name}
          </button>
        )}
        <div className="flex min-w-0 flex-1 items-center gap-2 text-muted-foreground">
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1">
            {title ? <span className={cn(stale && STALE_REVIEW_SHIMMER)}>{number}</span> : null}
            {live?.status ? (
              <span className="relative inline-flex">
                <ReviewChecksIndicator status={live.status} checksSummary={live.checksSummary} />
              </span>
            ) : null}
            {facts.length > 0 ? (
              <span className="[overflow-wrap:anywhere]">
                {title || live?.status ? '· ' : ''}
                {facts.join(' · ')}
              </span>
            ) : null}
          </span>
          <span
            className={cn(
              HOVER_CARD_LINE_ACTION,
              'flex size-5 shrink-0 items-center has-[[data-state=open]]:opacity-100'
            )}
          >
            {actions}
          </span>
        </div>
      </div>
    </div>
  )
}
