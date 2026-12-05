import React from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useMenuRowKeyboardHighlight } from './use-menu-row-keyboard-highlight'

const isTruncated = (label: HTMLElement): boolean => label.scrollWidth > label.clientWidth

/**
 * One-line row status; when it is cut off, the full text shows on hover and on keyboard highlight.
 * Rows with an info note skip it: the note names the same host, and two tooltips would stack.
 */
export function UsageStatusLabel({
  label,
  hasNote
}: {
  label: string
  hasNote: boolean
}): React.JSX.Element {
  const labelRef = React.useRef<HTMLSpanElement>(null)
  const [hoverOpen, setHoverOpen] = React.useState(false)
  const keyboard = useMenuRowKeyboardHighlight(labelRef, hasNote ? revealNever : isTruncated)
  const open = hoverOpen || keyboard.highlighted
  return (
    <Tooltip
      open={open}
      onOpenChange={(next) =>
        setHoverOpen(next && !hasNote && labelRef.current !== null && isTruncated(labelRef.current))
      }
    >
      <TooltipTrigger asChild>
        <span ref={labelRef} className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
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

const revealNever = (): boolean => false
