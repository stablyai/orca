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
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'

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

/** A row's text: the name with the time or the mark in its place, then a second line. The row's
 *  controls lie over the ends of both, always in the middle. */
export function BotRowText({
  children,
  beforeEnd = null,
  value = null,
  mark = null,
  secondLine = null,
  secondLineEnd = null,
  fold = null,
  menu = null
}: {
  children: React.ReactNode
  /** Right before the time, such as a shared bot's people icon. */
  beforeEnd?: React.ReactNode
  /** The time, or what stands in for it. */
  value?: React.ReactNode
  mark?: BotRowMark | null
  secondLine?: React.ReactNode
  secondLineEnd?: React.ReactNode
  /** A button, or only the arrow (`onToggle` left out) where the whole row folds. */
  fold?: BotRowFold | { open: boolean } | null
  menu?: React.ReactNode
}): React.JSX.Element {
  const markId = useId()
  const controls = fold !== null || menu !== null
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
  return (
    <div className="relative flex min-w-0 flex-1 flex-col justify-center">
      <div className={cn('flex flex-col', controls && covered)}>
        <div className={cn('flex min-w-0 items-center gap-1.5', !controls && covered)}>
          <span className="flex min-w-0 flex-1 items-center gap-1.5">{children}</span>
          {beforeEnd ? (
            <span className={cn('flex shrink-0', underControls)}>{beforeEnd}</span>
          ) : null}
          {value || mark || beforeEnd ? (
            <span
              className={cn(
                CARD_TIME_SLOT_CLASS_NAME,
                // A long summary leaves the name room.
                'max-w-[60%] text-muted-foreground',
                underControls
              )}
            >
              {mark ? (
                <span id={markId} role="img" aria-label={getWorktreeStatusLabel(mark)}>
                  <BotRowMarkGlyph mark={mark} />
                </span>
              ) : typeof value === 'string' ? (
                // The padding keeps descenders inside the clip.
                <span className="min-w-0 truncate py-0.5">{value}</span>
              ) : (
                value
              )}
            </span>
          ) : null}
        </div>
        {secondLineEnd ? (
          <div className="flex items-center gap-1.5">
            <div className="min-w-0 flex-1">{secondLine}</div>
            <span className={cn('flex shrink-0', underControls)}>{secondLineEnd}</span>
          </div>
        ) : (
          secondLine
        )}
      </div>
      {controls ? (
        <span className="absolute inset-y-0 right-0 flex items-center gap-1.5 can-hover:opacity-0 row-end-active:opacity-100">
          {/* Touch opens the same menu with a long press on the row; a keyboard still reaches this one. */}
          {menu ? (
            <span className="flex not-can-hover:not-has-focus-visible:sr-only">{menu}</span>
          ) : null}
          {fold ? (
            <BotRowChevron
              fold={fold}
              describedBy={mark ? markId : undefined}
              besideMenu={menu !== null}
            />
          ) : null}
        </span>
      ) : null}
    </div>
  )
}

export function BotRowChevron({
  fold,
  describedBy,
  besideMenu = false
}: {
  fold: BotRowFold | { open: boolean }
  describedBy: string | undefined
  besideMenu?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const icon = (
    <ChevronDown
      aria-hidden
      // The shift puts the arrow's ink on the edge, pointing either way.
      className={cn(
        'size-3.5 transition-transform',
        fold.open ? 'translate-x-[2.75px]' : 'translate-x-[4.5px] -rotate-90'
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
        besideMenu && 'can-hover:before:-left-1.5'
      )}
      aria-label={
        fold.open
          ? t('bots.chats.fold', 'Fold {{name}}', { name: fold.name })
          : t('bots.chats.unfold', 'Unfold {{name}}', { name: fold.name })
      }
      aria-describedby={describedBy}
      aria-expanded={fold.open}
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
