import React from 'react'
import { Info } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'

/** Decorative info icon; the owning menu item carries the note through aria-describedby. */
export function UsageNoteInfo({ note }: { note: string }): React.JSX.Element {
  const iconRef = React.useRef<HTMLSpanElement>(null)
  const [hoverOpen, setHoverOpen] = React.useState(false)
  const [keyboardOpen, setKeyboardOpen] = React.useState(false)
  const [pinned, setPinned] = React.useState(false)

  // Why: a menu item holds focus while highlighted, so the row's own focus drives the keyboard case.
  React.useEffect(() => {
    const item = iconRef.current?.closest<HTMLElement>('[role="menuitem"]')
    if (!item) {
      return
    }
    const onFocus = (): void => setKeyboardOpen(isKeyboardOrVirtualFocus())
    if (document.activeElement === item) {
      onFocus()
    }
    const onBlur = (): void => setKeyboardOpen(false)
    item.addEventListener('focus', onFocus)
    item.addEventListener('blur', onBlur)
    return () => {
      item.removeEventListener('focus', onFocus)
      item.removeEventListener('blur', onBlur)
    }
  }, [])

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
    document.addEventListener('scroll', unpin, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('scroll', unpin, true)
    }
  }, [pinned])

  return (
    <Tooltip open={pinned || hoverOpen || keyboardOpen} onOpenChange={setHoverOpen}>
      <TooltipTrigger asChild>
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
      </TooltipTrigger>
      <TooltipContent
        side="top"
        align="end"
        wrap="normal"
        onEscapeKeyDown={(event) => {
          // Why: Esc closes the note first and leaves the menu open.
          if (pinned || hoverOpen || keyboardOpen) {
            event.preventDefault()
            setPinned(false)
            setHoverOpen(false)
            setKeyboardOpen(false)
          }
        }}
        className="max-w-[240px]"
      >
        <span aria-hidden className="text-[11px]">
          {note}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}
