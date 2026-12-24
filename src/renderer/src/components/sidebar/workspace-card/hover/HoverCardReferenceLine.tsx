import type { MouseEvent, ReactNode } from 'react'
import { handleShimmerAnimationStart } from '@/components/ui/shared-animation-clock'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import type { WorkspaceAttachment } from '../../../../../../shared/worktree/types'
import { ReviewChecksIndicator } from '../metadata/WorktreeCardMetadataStatusBadges'
import { ReferenceStateIcon } from '../review/WorktreeCardReferenceRow'
import { STALE_REVIEW_SHIMMER } from '../review/worktree-review-presentation'
import { HOVER_CARD_LINE, HoverCardGlyph, HoverCardLineAction } from './hover-card-line'
import { getHoverTaskState, type HoverReference } from './hover-references'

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
  title,
  repeatsCard,
  number,
  facts,
  origin,
  stale,
  actions,
  onOpenLink,
  onManageLinks
}: HoverReference & {
  actions: ReactNode
  onOpenLink: (url: string, event: MouseEvent) => void
  onManageLinks?: (event: MouseEvent) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { item, url, live } = row
  const kind = kindAndNumber(item.type, number, t)
  // Alone on its line: the title is missing, or is the card's own.
  const short = !title || repeatsCard
  const name = short ? kind : title
  const label = [kind, title, origin].filter(Boolean).join(', ')
  // The link covers its whole line; the marks and the three dots sit above it.
  const nameClassName = cn(
    short ? 'shrink-0' : 'line-clamp-2 min-w-0 break-words',
    'text-left outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring',
    short && stale && STALE_REVIEW_SHIMMER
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
      <div className={cn('min-w-0 flex-1 not-can-hover:pr-6', short && 'flex gap-1')}>
        {url ? (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className={nameClassName}
            aria-label={label}
            title={short ? undefined : name}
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
            aria-label={label}
            title={short ? undefined : name}
            disabled={!onManageLinks}
            onClick={onManageLinks}
            onKeyDown={(event) => event.stopPropagation()}
          >
            {name}
          </button>
        )}
        <span className="flex min-h-lh min-w-0 flex-1 flex-wrap items-center gap-x-1 text-muted-foreground">
          {!short ? <span className={cn(stale && STALE_REVIEW_SHIMMER)}>{number}</span> : null}
          {live?.status ? (
            <span className="relative inline-flex">
              <ReviewChecksIndicator status={live.status} checksSummary={live.checksSummary} />
            </span>
          ) : null}
          {facts.length > 0 ? (
            <span className="[overflow-wrap:anywhere]">· {facts.join(' · ')}</span>
          ) : null}
        </span>
      </div>
      {/* Over the end of the first line, so the title keeps its whole width. */}
      <span className="absolute top-1 right-1.5 z-10 flex h-4 items-center">
        <HoverCardLineAction>
          <span className="rounded-sm bg-accent">{actions}</span>
        </HoverCardLineAction>
      </span>
    </div>
  )
}
