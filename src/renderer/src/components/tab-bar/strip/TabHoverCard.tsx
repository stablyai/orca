import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import { flushSync } from 'react-dom'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export function TabHoverCard({
  children,
  title,
  icon,
  programName,
  description,
  alert,
  showWhenUnclipped = false,
  programNameIsProse = false
}: {
  children: ReactNode
  title: string
  icon: ReactNode
  programName: string
  /** A function is read only while the card is open. */
  description?: string | (() => string)
  /** Controls below the program row; the card then stays open under the pointer. */
  alert?: ReactNode | ((dismiss: () => void) => ReactNode)
  /** The card says something the tab cannot (a program row, a group room's members), so it opens
   *  even for a full title. */
  showWhenUnclipped?: boolean
  /** The program row is a sentence or name list, so it wraps at words instead of anywhere. */
  programNameIsProse?: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLElement>(null)
  // Remove the portal before navigation can start rendering a slower destination.
  const dismiss = () => flushSync(() => setOpen(false))
  const interactive = alert !== undefined && alert !== null
  const canOpen = (): boolean => {
    const label = triggerRef.current?.querySelector<HTMLElement>('.tab-label')
    return interactive || showWhenUnclipped || !!(label && label.scrollWidth > label.clientWidth)
  }

  useEffect(() => {
    if (!open || interactive || showWhenUnclipped) {
      return
    }
    const label = triggerRef.current?.querySelector<HTMLElement>('.tab-label')
    if (!label) {
      return
    }
    const observer = new ResizeObserver(() => {
      if (label.scrollWidth <= label.clientWidth) {
        setOpen(false)
      }
    })
    observer.observe(label)
    return () => observer.disconnect()
  }, [open, interactive, showWhenUnclipped, title])

  const pendingPreview = useRef<number | null>(null)
  const cancelPreview = (): void => {
    if (pendingPreview.current !== null) {
      cancelAnimationFrame(pendingPreview.current)
      pendingPreview.current = null
    }
  }
  const handleOpenChange = (nextOpen: boolean): void => {
    cancelPreview()
    const tab = nextOpen ? triggerRef.current?.querySelector('[role="tab"]:focus-visible') : null
    const strip = tab?.closest('[data-tab-strip-scroller]')
    if (!strip || strip.scrollWidth <= strip.clientWidth) {
      setOpen(nextOpen && canOpen())
      return
    }
    // The queued scroll from revealing the tab would dismiss a tooltip opened during focus.
    setOpen(false)
    const left = strip.scrollLeft
    pendingPreview.current = requestAnimationFrame(() => {
      pendingPreview.current = null
      if (document.activeElement === tab && strip.scrollLeft === left) {
        setOpen(canOpen())
      }
    })
  }

  return (
    <Tooltip open={open} onOpenChange={handleOpenChange} disableHoverableContent={!interactive}>
      <TooltipTrigger
        ref={(node) => {
          triggerRef.current = node
        }}
        asChild
        onBlur={cancelPreview}
        onPointerDown={cancelPreview}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            cancelPreview()
          }
        }}
        onFocus={(event) => {
          // Nested controls own their focus hints.
          if (event.target !== event.currentTarget && !event.target.matches('[role="tab"]')) {
            event.preventDefault()
          } else if (open && event.target.matches(':focus-visible')) {
            // An already hovered tab gets no new open request on focus.
            handleOpenChange(true)
          }
        }}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent
        variant={interactive ? 'tab-preview-interactive' : 'tab-preview'}
        showArrow={false}
        side="bottom"
        align="start"
        sideOffset={4}
        data-tab-hover-card="true"
        // Why: React bubbles portal events to the tab strip, whose handlers would act on the tab.
        onContextMenu={stopTabStripEvent}
        onPointerDown={stopTabStripEvent}
        onMouseDown={stopTabStripEvent}
        onClick={stopTabStripEvent}
        onDoubleClick={stopTabStripEvent}
      >
        <div className="space-y-2 text-left">
          <div className="space-y-1">
            <div className="break-words font-medium" data-tab-hover-card-title>
              {title}
            </div>
            <TabHoverCardDescription description={description} />
          </div>
          <div
            className="flex items-center gap-2 text-muted-foreground"
            data-tab-hover-card-program
          >
            <span className="flex h-4 min-w-4 shrink-0 items-center justify-center" aria-hidden>
              {icon}
            </span>
            <span className={`min-w-0 ${programNameIsProse ? 'break-words' : 'break-all'}`}>
              {programName}
            </span>
          </div>
          {typeof alert === 'function' ? alert(dismiss) : alert}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}

function stopTabStripEvent(event: SyntheticEvent): void {
  event.stopPropagation()
}

// Only mounted while the card is open, so a function description is read then.
function TabHoverCardDescription({
  description
}: {
  description: string | (() => string) | undefined
}): React.JSX.Element | null {
  const text = typeof description === 'function' ? description() : description
  return text ? <div className="break-all text-muted-foreground">{text}</div> : null
}
