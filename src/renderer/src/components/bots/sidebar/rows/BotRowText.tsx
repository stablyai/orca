// The text of every Bots sidebar row and its end: one right edge and one time spot, shared by bots, groups, chats and folders.
import type React from 'react'
import { useId } from 'react'
import { ChevronDown } from 'lucide-react'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import {
  CARD_TIME_SLOT_CLASS_NAME,
  CardWorkingSpinner
} from '@/components/sidebar/workspace-card/slots/WorktreeCardSlot'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'

/** The row whose hover or keyboard focus `row-end-active:` waits on. */
const ROW_END_HOST = 'group/row-end'

/** A row's right inset, so its content ends on the Projects list's time edge. The card's border takes 1px of it. */
export const BOT_ROW_END_CLASS_NAME = {
  card: cn(ROW_END_HOST, 'pr-2.5'),
  line: cn(ROW_END_HOST, 'pr-2.75')
}

/** Everything at a row's end fades under its controls. Opacity, not visibility: screen readers still get it. */
const UNDER_CONTROLS = 'row-end-active:pointer-events-none row-end-active:opacity-0'

export type BotRowMark = 'permission' | 'working' | 'failed'

export type BotRowFold = {
  open: boolean
  name: string
  onToggle: (event: React.MouseEvent<HTMLButtonElement>) => void
}

export function BotRowMarkGlyph({ mark }: { mark: BotRowMark }): React.JSX.Element {
  return mark === 'working' ? (
    <CardWorkingSpinner />
  ) : (
    <StatusIndicator
      status={mark}
      showTooltip={false}
      // The failed dot is 3px narrower than its box on each side.
      className={mark === 'failed' ? '-mr-0.75' : undefined}
      aria-hidden
    />
  )
}

/** A row's text: the name with the time at its end, then a second line. The row's controls and its
 *  badge sit side by side on the row's middle, as its picture does; hover never covers the badge. */
export function BotRowText({
  children,
  value = null,
  controlsEnd,
  secondLine = null,
  secondLineEnd = null,
  fold = null,
  menu = null,
  badge = null,
  describedBy
}: {
  children: React.ReactNode
  /** The time, or what stands in for it. */
  value?: React.ReactNode
  controlsEnd?: React.ReactNode
  secondLine?: React.ReactNode
  secondLineEnd?: React.ReactNode
  /** A button, or only the arrow (`onToggle` left out) where the whole row folds. */
  fold?: BotRowFold | { open: boolean } | null
  menu?: React.ReactNode
  /** What waits on the owner, in the time's place. Hover never covers it. */
  badge?: React.ReactNode
  /** The id of what else the fold control says, such as its picture's status. */
  describedBy?: string
}): React.JSX.Element {
  const badgeId = useId()
  const controls = !controlsEnd && (fold !== null || menu !== null)
  const underControls = controls && UNDER_CONTROLS
  const covered = cn(
    // Touch keeps the chevron on screen, so the text ends before it. The margin and padding keep
    // focus rings inside the mask.
    '-m-1 p-1 not-can-hover:pr-7',
    // Fades the text under the controls in place, so nothing moves.
    menu
      ? 'row-end-active:mask-[linear-gradient(to_left,transparent_48px,#000_60px)]'
      : fold && 'row-end-active:mask-[linear-gradient(to_left,transparent_20px,#000_32px)]'
  )
  const nameLine = (
    <div className={cn('flex min-w-0 items-center gap-1.5', !controlsEnd && !controls && covered)}>
      <span className="flex min-w-0 flex-1 items-center gap-1.5">{children}</span>
      {value ? (
        <span
          className={cn(
            CARD_TIME_SLOT_CLASS_NAME,
            // A long summary leaves the name room.
            'max-w-[60%] text-muted-foreground',
            underControls
          )}
        >
          {typeof value === 'string' ? (
            // The padding keeps descenders inside the clip.
            <span className="min-w-0 truncate py-0.5">{value}</span>
          ) : (
            value
          )}
        </span>
      ) : null}
    </div>
  )
  const overlay = controls ? (
    <span className="absolute inset-y-0 right-0 flex items-center gap-1.5 can-hover:opacity-0 row-end-active:opacity-100">
      {/* Touch opens the same menu with a long press on the row; a keyboard still reaches this one. */}
      {menu ? (
        <span className="flex not-can-hover:not-has-focus-visible:sr-only">{menu}</span>
      ) : null}
      {fold ? (
        <BotRowChevron
          fold={fold}
          describedBy={[describedBy, badge && badgeId].filter(Boolean).join(' ') || undefined}
          besideMenu={menu !== null}
          besideBadge={Boolean(badge)}
        />
      ) : null}
    </span>
  ) : null
  return (
    <>
      <div className="relative flex min-w-0 flex-1 flex-col justify-center">
        <div className={cn('flex flex-col', controls && covered)}>
          {nameLine}
          {secondLineEnd ? (
            <div className="flex items-center gap-1.5">
              <div className="min-w-0 flex-1">{secondLine}</div>
              <span className={cn('flex shrink-0', underControls)}>{secondLineEnd}</span>
            </div>
          ) : (
            secondLine
          )}
        </div>
        {overlay}
      </div>
      {badge ? (
        <span
          id={badgeId}
          className="ml-2 flex shrink-0 items-center self-center in-data-[worktree-sidebar-drag-preview]:hidden"
        >
          {badge}
        </span>
      ) : null}
      {controlsEnd && (
        <span className="flex shrink-0 items-center">
          <span className="flex can-hover:w-0 can-hover:overflow-hidden row-end-active:w-auto row-end-active:overflow-visible">
            {menu}
          </span>
          {fold && 'onToggle' in fold ? (
            <button
              type="button"
              className="flex size-6 items-center justify-center rounded-sm hover:bg-accent"
              aria-expanded={fold.open}
              aria-label={fold.name}
              onClick={(event) => {
                event.stopPropagation()
                fold.onToggle(event)
              }}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <ChevronDown className={cn('size-3', !fold.open && '-rotate-90')} />
            </button>
          ) : (
            <span className="size-6" />
          )}
          {controlsEnd}
        </span>
      )}
    </>
  )
}

export function BotRowChevron({
  fold,
  describedBy,
  besideMenu = false,
  besideBadge = false
}: {
  fold: BotRowFold | { open: boolean }
  describedBy: string | undefined
  besideMenu?: boolean
  besideBadge?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const icon = (
    <ChevronDown
      aria-hidden
      // The shift puts the open arrow's ink on the edge. The same when folded, so it turns in place.
      className={cn(
        'size-3.5 transition-transform',
        !fold.open && '-rotate-90',
        !besideBadge && 'translate-x-[2.75px]'
      )}
    />
  )
  if (!('onToggle' in fold)) {
    return <span className="text-muted-foreground">{icon}</span>
  }
  return (
    <button
      type="button"
      className={cn(
        'relative flex h-5 cursor-pointer items-center rounded-sm text-muted-foreground outline-none before:absolute before:-inset-x-3 before:-inset-y-1 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
        // Stops at the gap, off the menu button. Touch hides that button, so it keeps the full reach.
        besideMenu && 'can-hover:before:-left-1.5',
        besideBadge && 'before:-right-1.5'
      )}
      aria-label={
        fold.open
          ? t('bots.chats.fold', 'Fold {{name}}', { name: fold.name })
          : t('bots.chats.unfold', 'Unfold {{name}}', { name: fold.name })
      }
      aria-describedby={describedBy}
      aria-expanded={fold.open}
      {...keepPaneFocusPressProps}
      onClick={(event) => {
        event.stopPropagation()
        fold.onToggle(event)
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {icon}
    </button>
  )
}
