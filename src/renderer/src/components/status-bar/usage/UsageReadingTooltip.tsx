import React, { createContext, useContext, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import * as Slot from 'radix-ui/slot'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { FullSpentBarContext } from './usage-meter'

type TriggerProps = React.HTMLAttributes<HTMLElement> & { ref?: React.RefCallback<HTMLElement> }
type Read = () => string

/** `trigger` is what the tooltip gives its trigger; the bar in use passes its events on to it. */
function createSharedTooltip(setRead: (update: () => Read) => void, onRelease: () => void) {
  let trigger: TriggerProps = {}
  let current: object | null = null
  let element: HTMLElement | null = null
  let described: HTMLElement | null = null
  const refresh = (bar: object, read: Read): void => {
    if (current === bar) {
      setRead(() => read)
    }
  }
  return {
    attach: (props: TriggerProps): void => {
      trigger = props
      const id = props['aria-describedby']
      described?.removeAttribute('aria-describedby')
      described = id ? element : null
      described?.setAttribute('aria-describedby', id ?? '')
    },
    trigger: (): TriggerProps => trigger,
    show: (bar: object, target: HTMLElement, read: Read): void => {
      if (current !== bar) {
        current = bar
        element = target
        trigger.ref?.(target)
        refresh(bar, read)
      }
    },
    refresh,
    release: (bar: object): void => {
      if (current === bar) {
        current = null
        onRelease()
      }
    }
  }
}
type SharedTooltip = ReturnType<typeof createSharedTooltip>

const UsageReadingSurfaceContext = createContext<SharedTooltip | null>(null)
const TIMING = { delayDuration: 100, skipDelayDuration: 300 }

/** Whether usage readings show in tooltips here; chat and Settings keep browser titles. */
export function useUsageReadingSurface(): boolean {
  return useContext(UsageReadingSurfaceContext) !== null
}

/** The status bar's usage area and its popovers: fast usage tooltips, and spent limits fill their bar. */
export function UsageReadingSurface({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  const [read, setRead] = useState<Read>(() => String)
  // Why held here: opening tells other tooltips to close, and this one, still fading, would obey.
  const [open, setOpen] = useState(false)
  const [releases, setReleases] = useState(0)
  const [shared] = useState(() =>
    createSharedTooltip(setRead, () => {
      setOpen(false)
      setReleases((count) => count + 1)
    })
  )
  return (
    <UsageReadingSurfaceContext value={shared}>
      <FullSpentBarContext value>
        <TooltipProvider {...TIMING}>{children}</TooltipProvider>
      </FullSpentBarContext>
      {/* Why the key: a removed bar gets no leave event, so its tooltip and any wait go with it. */}
      <TooltipProvider key={releases} {...TIMING}>
        <Tooltip open={open} onOpenChange={setOpen}>
          <TooltipTrigger asChild>
            <SharedTrigger shared={shared} />
          </TooltipTrigger>
          <TooltipContent
            side="top"
            sideOffset={6}
            wrap="normal"
            className="max-w-80 wrap-break-word whitespace-pre-line"
          >
            {/* Why a component: it mounts, and so formats, only while the tooltip is open. */}
            <ReadingText read={read} />
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </UsageReadingSurfaceContext>
  )
}

function SharedTrigger({ shared, ...props }: TriggerProps & { shared: SharedTooltip }): null {
  useLayoutEffect(() => shared.attach(props))
  return null
}

function ReadingText({ read }: { read: Read }): string {
  return read()
}

type ReadingProps = {
  read: Read
  title?: string | null
  children: React.ReactElement
}

export function UsageReadingTooltip({ title, ...props }: ReadingProps): React.JSX.Element {
  const shared = useContext(UsageReadingSurfaceContext)
  if (shared) {
    return <SharedReading {...props} shared={shared} />
  }
  return title ? <Slot.Root title={title}>{props.children}</Slot.Root> : props.children
}

/** One tooltip serves every bar: long account lists would otherwise mount hundreds. */
function SharedReading({
  shared,
  read,
  children
}: ReadingProps & { shared: SharedTooltip }): React.JSX.Element {
  const bar = useRef(null)
  useLayoutEffect(() => shared.refresh(bar, read), [shared, read])
  useLayoutEffect(() => () => shared.release(bar), [shared])
  return (
    <Slot.Root
      onPointerMove={(event) => {
        if (event.buttons) {
          return
        }
        shared.show(bar, event.currentTarget, read)
        shared.trigger().onPointerMove?.(event)
      }}
      // Why flushed: the next bar's enter can follow at once, and must find this one closed.
      onPointerLeave={(event) => flushSync(() => shared.trigger().onPointerLeave?.(event))}
      onPointerDown={(event) => {
        shared.trigger().onPointerDown?.(event)
        // Why: a press only closes an open tooltip; a click also ends the wait for one.
        shared.trigger().onClick?.(event)
      }}
      onClick={(event) => shared.trigger().onClick?.(event)}
      onFocus={(event) => {
        shared.trigger().onFocus?.(event)
        if (!event.defaultPrevented) {
          shared.show(bar, event.currentTarget, read)
        }
      }}
      onBlur={(event) => shared.trigger().onBlur?.(event)}
    >
      {children}
    </Slot.Root>
  )
}
