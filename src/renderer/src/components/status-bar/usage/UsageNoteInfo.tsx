import React from 'react'
import { Info } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useMenuRowKeyboardHighlight } from './use-menu-row-keyboard-highlight'

/**
 * Decorative info icon; the owning menu item carries the note through aria-describedby.
 * `children` (the row's status label) share the trigger, so hovering either opens the one note.
 */
export function UsageNoteInfo({
  note,
  children
}: {
  note: string
  children?: React.ReactNode
}): React.JSX.Element {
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

  // Why: a pinned note ends on any press elsewhere, so only one stays pinned across rows.
  React.useEffect(() => {
    if (!pinned) {
      return
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node && iconRef.current?.contains(event.target))) {
        setPinned(false)
      }
    }
    const unpin = (): void => setPinned(false)
    document.addEventListener('pointerdown', onPointerDown, true)
    // Why: a wheel-scrolled roster moves the row away from a pinned note.
    menuEl?.addEventListener('scroll', unpin, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      menuEl?.removeEventListener('scroll', unpin, true)
    }
  }, [pinned, menuEl])

  return (
    <Tooltip open={pinned || hoverOpen || keyboardOpen} onOpenChange={setHoverOpen}>
      {/* Why no describedby: the row already describes the note; a second link would announce it twice. */}
      <TooltipTrigger asChild aria-describedby={undefined}>
        <span className="flex min-w-0 flex-1 items-center gap-2.5">
          {children}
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
              setPinned((value) => !value)
            }}
            className="-m-[6px] flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
          >
            <Info size={13} />
          </span>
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
          if (pinned || hoverOpen || keyboardOpen) {
            event.preventDefault()
            setPinned(false)
            setHoverOpen(false)
            clearKeyboardOpen()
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
