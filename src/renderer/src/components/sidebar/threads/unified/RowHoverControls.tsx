import type { KeyboardEvent, MouseEvent, ReactNode, SyntheticEvent } from 'react'
import { cn } from '@/lib/class-names'

const stop = (event: SyntheticEvent) => event.stopPropagation()

/** Keeps a control's own clicks and keys from also opening its row. */
export const rowControlGuards = {
  onClick: (event: MouseEvent) => event.stopPropagation(),
  onMouseDown: stop,
  onPointerDown: stop,
  onKeyDown: (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.stopPropagation()
    }
  }
}

export const ROW_CONTROL_CLASS_NAME =
  'inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground/70 hover:text-foreground'

/** A row's buttons; they take the place of its time while the row is hovered. */
export function RowHoverControls({
  time,
  hoverOnly = false,
  held = false,
  children
}: {
  time?: ReactNode
  /** Where nothing hovers, keep what the buttons would cover; the row's menu has the actions. */
  hoverOnly?: boolean
  /** An open menu takes the row's hover, so it keeps the buttons where hover put them. */
  held?: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'group/thread-done relative grid shrink-0 items-center justify-items-end leading-none',
        // Long words give way before the row's edge does.
        hoverOnly && 'min-w-0 shrink grid-cols-[minmax(0,auto)]'
      )}
    >
      {time ? (
        <span
          className={cn(
            'pointer-events-none flex items-center [grid-area:1/1] transition-opacity duration-150',
            'group-hover/compact-agent-row:opacity-0 group-data-[state=open]/thread-hover:opacity-0 group-has-focus-visible/thread-done:opacity-0',
            // Narrow compact agent rows keep the time and offer Done in the context menu.
            '@max-[12rem]/compact-agent:opacity-100!',
            hoverOnly ? 'max-w-full min-w-0' : '[@media(hover:none)]:opacity-0',
            held && 'opacity-0'
          )}
        >
          {time}
        </span>
      ) : null}
      <span
        className={cn(
          // Its row lets clicks through everywhere else.
          '-me-[3px] inline-flex items-center gap-1.5 [grid-area:1/1] transition-opacity duration-150',
          '@max-[12rem]/compact-agent:hidden',
          // Unseen, it must not take a tap.
          hoverOnly
            ? 'pointer-events-none opacity-0 group-hover/compact-agent-row:pointer-events-auto'
            : 'pointer-events-auto can-hover:opacity-0',
          'group-hover/compact-agent-row:opacity-100 group-data-[state=open]/thread-hover:opacity-100 has-focus-visible:opacity-100',
          held && 'pointer-events-auto opacity-100 can-hover:opacity-100'
        )}
      >
        {children}
      </span>
    </span>
  )
}
