import {
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type SyntheticEvent
} from 'react'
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
  panes,
  alert,
  singleLine = false,
  programNameIsProse = false
}: {
  children: ReactNode
  title: string
  icon: ReactNode
  programName: string
  /** A function is read only while the card is open. */
  description?: string | (() => string)
  singleLine?: boolean
  panes?: (dismiss: () => void) => ReactNode
  /** Interactive content below the program row keeps the card open under the pointer. */
  alert?: ReactNode | ((dismiss: () => void) => ReactNode)
  /** The program row is a sentence or name list, so it wraps at words instead of anywhere. */
  programNameIsProse?: boolean
}): React.JSX.Element {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const content = useRef<HTMLDivElement>(null)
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
  const dismiss = () =>
    flushSync(() => {
      setGap(null)
      setOpen(false)
    })
  const interactive = panes != null || alert != null

  return (
    <Tooltip
      open={open || gap !== null}
      onOpenChange={setOpen}
      disableHoverableContent={!interactive}
    >
      <TooltipTrigger
        asChild
        data-tab-preview-id={id}
        ref={trigger}
        onBlur={(event) => {
          if (panes && content.current?.contains(event.relatedTarget)) {
            event.preventDefault()
          }
        }}
        onKeyDown={(event) => {
          if (panes && open && event.target === event.currentTarget && event.key === 'ArrowDown') {
            event.preventDefault()
            event.stopPropagation()
            content.current?.querySelector<HTMLElement>('[data-tab-pane-id]')?.focus()
          }
        }}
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
        aria-label={interactive ? title : undefined}
        ref={content}
        onBlur={(event) => {
          if (panes && !event.currentTarget.contains(event.relatedTarget)) {
            setGap(null)
            setOpen(false)
          }
        }}
        onKeyDown={(event) => {
          if (!panes) {
            return
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            trigger.current?.focus()
            dismiss()
          }
        }}
        onEscapeKeyDown={() => {
          if (panes && content.current?.contains(document.activeElement)) {
            trigger.current?.focus()
          }
          setGap(null)
        }}
        // Why: React bubbles portal events to the tab strip, whose handlers would act on the tab.
        onContextMenu={stopTabStripEvent}
        onPointerDown={stopTabStripEvent}
        onMouseDown={stopTabStripEvent}
        onClick={stopTabStripEvent}
        onDoubleClick={stopTabStripEvent}
      >
        <div className="space-y-2 text-left">
          <div className="space-y-1">
            <div
              className={singleLine ? 'truncate font-medium' : 'break-words font-medium'}
              data-tab-hover-card-title
            >
              {title}
            </div>
            <TabHoverCardDescription description={description} />
          </div>
          {panes ? (
            panes(dismiss)
          ) : (
            <div
              className="flex items-start gap-1.5 text-muted-foreground leading-4"
              data-tab-hover-card-program
            >
              <span
                className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center [&>*]:mr-0!"
                aria-hidden
              >
                {icon}
              </span>
              <span
                className={`min-w-0 ${singleLine ? 'truncate' : programNameIsProse ? 'break-words' : 'break-all'}`}
              >
                {programName}
              </span>
            </div>
          )}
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
