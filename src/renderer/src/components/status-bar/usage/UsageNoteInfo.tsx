import React from 'react'
import { Info } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useMenuRowKeyboardHighlight } from './use-menu-row-keyboard-highlight'
import { useExclusiveUsageTooltip } from './use-exclusive-usage-tooltip'

/** Decorative info icon; the owning menu item carries the note through aria-describedby. */
export function UsageNoteInfo({ note }: { note: string }): React.JSX.Element {
  const iconRef = React.useRef<HTMLSpanElement>(null)
  const [hoverOpen, setHoverOpen] = React.useState(false)
  const [pinned, setPinned] = React.useState(false)
  const {
    highlighted: keyboardOpen,
    clear: clearKeyboardOpen,
    item,
    menu: menuEl
  } = useMenuRowKeyboardHighlight(iconRef)

  React.useEffect(() => {
    if (!item) {
      return
    }
    // Why: a click whose press and release straddle the icon boundary lands on the row and must not select it.
    let downOnIcon = false
    let upOnIcon = false
    const onIcon = (event: Event): boolean =>
      event.target instanceof Node && Boolean(iconRef.current?.contains(event.target))
    const onPointerDown = (event: PointerEvent): void => {
      downOnIcon = onIcon(event)
      upOnIcon = false
    }
    const onPointerUp = (event: PointerEvent): void => {
      upOnIcon = onIcon(event)
    }
    const resetPress = (): void => {
      downOnIcon = false
      upOnIcon = false
    }
    // Why: a leave with a button held is an excursion; the press origin must survive it.
    const onPointerLeave = (event: PointerEvent): void => {
      if (event.buttons === 0) {
        resetPress()
      }
    }
    const onClick = (event: MouseEvent): void => {
      const straddled = downOnIcon !== upOnIcon
      resetPress()
      if (straddled) {
        event.stopPropagation()
      }
    }
    item.addEventListener('pointerdown', onPointerDown, true)
    item.addEventListener('pointerup', onPointerUp, true)
    item.addEventListener('pointercancel', resetPress, true)
    // Target-only: pointerleave does not bubble, so capture would fire when leaving the icon for the row.
    item.addEventListener('pointerleave', onPointerLeave)
    item.addEventListener('keydown', resetPress, true)
    item.addEventListener('click', onClick, true)
    return () => {
      item.removeEventListener('pointerdown', onPointerDown, true)
      item.removeEventListener('pointerup', onPointerUp, true)
      item.removeEventListener('pointercancel', resetPress, true)
      item.removeEventListener('pointerleave', onPointerLeave)
      item.removeEventListener('keydown', resetPress, true)
      item.removeEventListener('click', onClick, true)
    }
  }, [item])

  // Why: a pinned note ends on any press elsewhere or on arrow navigation to another row.
  React.useEffect(() => {
    if (!pinned) {
      return
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node && iconRef.current?.contains(event.target))) {
        setPinned(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        setPinned(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [pinned])

  // Why: a wheel-scrolled roster moves the row away from a pinned or hovered note.
  React.useEffect(() => {
    if (!menuEl || !(pinned || hoverOpen)) {
      return
    }
    const close = (): void => {
      setPinned(false)
      setHoverOpen(false)
    }
    menuEl.addEventListener('scroll', close, true)
    return () => menuEl.removeEventListener('scroll', close, true)
  }, [pinned, hoverOpen, menuEl])

  const open = pinned || hoverOpen || keyboardOpen
  const closeAll = (): void => {
    setPinned(false)
    setHoverOpen(false)
    clearKeyboardOpen()
  }
  useExclusiveUsageTooltip(open, closeAll)

  return (
    <Tooltip open={open} onOpenChange={setHoverOpen}>
      {/* Why no describedby: the row already describes the note; a second link would announce it twice. */}
      <TooltipTrigger asChild aria-describedby={undefined}>
        <span
          ref={iconRef}
          aria-hidden
          data-usage-note-info
          // Why: a release here with no press on the row makes the menu item synthesize a click.
          onPointerUp={(event) => event.stopPropagation()}
          // Why: the row is a menu item; pinning must not select it or close the menu.
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            if (pinned) {
              closeAll()
            } else {
              setPinned(true)
            }
          }}
          className="-m-[6px] flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
        >
          <Info size={13} />
        </span>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        align="end"
        collisionBoundary={menuEl ?? undefined}
        collisionPadding={0}
        wrap="normal"
        onEscapeKeyDown={(event) => {
          // Why: Esc closes the note first and leaves the menu open.
          if (open) {
            event.preventDefault()
            closeAll()
          }
        }}
        className="max-w-[min(240px,var(--radix-tooltip-content-available-width))]"
      >
        <span aria-hidden className="text-2xs [overflow-wrap:anywhere]">
          {note}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}
