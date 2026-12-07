import React from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { UsageNoteInfo } from './UsageNoteInfo'
import { useMenuRowKeyboardHighlight } from './use-menu-row-keyboard-highlight'
import { useExclusiveUsageTooltip } from './use-exclusive-usage-tooltip'

const LABEL_CLASS = 'min-w-0 flex-1 truncate text-2xs text-muted-foreground'

const isTruncated = (label: HTMLElement): boolean => label.scrollWidth > label.clientWidth

/**
 * One-line row status. With an info note, the icon is the only reader (the note names the host).
 * Without one, a cut-off label shows its full text on hover and on keyboard highlight.
 */
export function UsageStatusLabel({
  label,
  note,
  className
}: {
  label: string
  note?: string | null
  /** Extra classes for the label text (e.g. the refresh pulse). */
  className?: string
}): React.JSX.Element {
  if (note) {
    return (
      <>
        <span className={cn(LABEL_CLASS, className)}>{label}</span>
        <UsageNoteInfo note={note} />
      </>
    )
  }
  return <TruncatedLabel label={label} className={className} />
}

function TruncatedLabel({
  label,
  className
}: {
  label: string
  className?: string
}): React.JSX.Element {
  const labelRef = React.useRef<HTMLSpanElement>(null)
  const [hoverOpen, setHoverOpen] = React.useState(false)
  const keyboard = useMenuRowKeyboardHighlight(labelRef, isTruncated, label)
  const open = hoverOpen || keyboard.highlighted
  const { clear: clearKeyboard, menu } = keyboard
  useExclusiveUsageTooltip(open, () => {
    setHoverOpen(false)
    clearKeyboard()
  })
  // Why: the menu scrolls itself, and its scroll never reaches the window listener Radix uses.
  React.useEffect(() => {
    if (!menu || !hoverOpen) {
      return
    }
    const close = (): void => setHoverOpen(false)
    menu.addEventListener('scroll', close, true)
    return () => menu.removeEventListener('scroll', close, true)
  }, [menu, hoverOpen])
  return (
    <Tooltip
      open={open}
      onOpenChange={(next) =>
        setHoverOpen(next && labelRef.current !== null && isTruncated(labelRef.current))
      }
    >
      {/* Why no describedby: the label is row text; linking it to the aria-hidden tooltip adds nothing. */}
      <TooltipTrigger asChild aria-describedby={undefined}>
        <span ref={labelRef} className={cn(LABEL_CLASS, className)}>
          {label}
        </span>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        align="start"
        collisionBoundary={keyboard.menu ?? undefined}
        collisionPadding={0}
        wrap="normal"
        onEscapeKeyDown={(event) => {
          // Why: Esc closes the label first and leaves the menu open, like the info note.
          if (open) {
            event.preventDefault()
            setHoverOpen(false)
            keyboard.clear()
          }
        }}
        className="max-w-[min(240px,var(--radix-tooltip-content-available-width))]"
      >
        <span aria-hidden className="text-2xs [overflow-wrap:anywhere]">
          {label}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}
