import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import { flushSync } from 'react-dom'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

// Check the rendered names only when a preview is requested. A live title can change without a strip render.
function hasMatchingTab(trigger: HTMLElement | null): boolean {
  const strip = trigger?.closest('[data-tab-strip-scroller]')
  const name = trigger?.querySelector('.tab-label')?.textContent
  if (!strip || !name) {
    return false
  }
  for (const other of strip.querySelectorAll('[data-tab-id]')) {
    if (other !== trigger && other.querySelector('.tab-label')?.textContent === name) {
      return true
    }
  }
  return false
}

const MAX_DATE_MS = 8.64e15
const openedTimeOptions: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'medium' }

function TabOpenedAt({ timestamp }: { timestamp: number }): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  return (
    <div className="text-muted-foreground">
      {t('tabHoverCard.openedAt', 'Opened {{time}}', {
        time: uiDateTimeFormat(openedTimeOptions, locale).format(timestamp)
      })}
    </div>
  )
}

export function TabHoverCard({
  children,
  title,
  openedAt,
  icon,
  programName,
  description,
  alert,
  showWhenUnclipped = false,
  programNameIsProse = false
}: {
  children: ReactNode
  title: string
  openedAt?: number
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
  const timestamp =
    openedAt !== undefined && openedAt > 0 && openedAt <= MAX_DATE_MS ? openedAt : null
  const canOpen = (): boolean => {
    const label = triggerRef.current?.querySelector<HTMLElement>('.tab-label')
    return (
      interactive ||
      showWhenUnclipped ||
      !!(label && label.scrollWidth > label.clientWidth) ||
      (timestamp !== null && hasMatchingTab(triggerRef.current))
    )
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
      if (
        label.scrollWidth <= label.clientWidth &&
        !(timestamp !== null && hasMatchingTab(triggerRef.current))
      ) {
        setOpen(false)
      }
    })
    observer.observe(label)
    return () => observer.disconnect()
  }, [open, interactive, showWhenUnclipped, title, timestamp])

  return (
    <Tooltip
      open={open}
      onOpenChange={(nextOpen) => setOpen(nextOpen && canOpen())}
      disableHoverableContent={!interactive}
    >
      <TooltipTrigger
        ref={(node) => {
          triggerRef.current = node
        }}
        asChild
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
            {timestamp !== null ? <TabOpenedAt timestamp={timestamp} /> : null}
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
