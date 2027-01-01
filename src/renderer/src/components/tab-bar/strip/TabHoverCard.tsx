import { useLayoutEffect, useId, useState, type ReactNode, type SyntheticEvent } from 'react'
import { flushSync } from 'react-dom'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTabPreviewSelection } from './TabStripTooltipProvider'

function previewAt(target: EventTarget | null): string | null {
  return target instanceof Element
    ? (target.closest('[data-tab-preview-id]')?.getAttribute('data-tab-preview-id') ?? null)
    : null
}

export function TabHoverCard({
  children,
  title,
  icon,
  programName,
  description,
  alert,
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
  /** The program row is a sentence or name list, so it wraps at words instead of anywhere. */
  programNameIsProse?: boolean
}): React.JSX.Element {
  const id = useId()
  const [selected, select] = useTabPreviewSelection()
  const open = selected === id
  const setOpen = (next: boolean) =>
    select((current) => (next ? id : current === id ? null : current))
  const [gap, setGap] = useState<HTMLElement | null>(null)
  // Keyboard focus can open another preview while the pointer rests in the gap.
  if (gap && selected !== null && !open) {
    setGap(null)
  }
  useLayoutEffect(() => {
    if (!gap) {
      return
    }
    const leaveGap = (event: PointerEvent) => {
      const next = previewAt(event.relatedTarget)
      if (next && event.buttons === 0) {
        select(next)
      }
      setGap(null)
    }
    gap.addEventListener('pointerout', leaveGap)
    gap.addEventListener('pointerdown', leaveGap)
    return () => {
      gap.removeEventListener('pointerout', leaveGap)
      gap.removeEventListener('pointerdown', leaveGap)
    }
  }, [gap, select])
  // Remove the portal before navigation can start rendering a slower destination.
  const dismiss = () => flushSync(() => setOpen(false))
  const interactive = alert !== undefined && alert !== null

  return (
    <Tooltip
      open={open || gap !== null}
      onOpenChange={setOpen}
      disableHoverableContent={!interactive}
    >
      <TooltipTrigger
        asChild
        data-tab-preview-id={id}
        onPointerOut={(event) => {
          // Leaving an open child hint for its own tab does not re-enter the tab trigger.
          if (
            event.target !== event.currentTarget &&
            event.target instanceof Element &&
            event.target.matches('[data-slot="tooltip-trigger"][data-state$="-open"]') &&
            previewAt(event.relatedTarget) === id
          ) {
            select(id)
          }
        }}
        onPointerLeave={(event) => {
          const next = event.relatedTarget
          if (!open || event.buttons !== 0) {
            return
          }
          const nextId = previewAt(next)
          if (nextId) {
            select(nextId)
          } else if (next instanceof HTMLElement && next.matches('[data-tab-strip-scroller]')) {
            setGap(next)
          }
        }}
        onFocus={(event) => {
          // Nested controls own their focus hints.
          if (event.target !== event.currentTarget) {
            event.preventDefault()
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
        onEscapeKeyDown={() => setGap(null)}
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
