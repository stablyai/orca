import React, { createContext, useContext, useLayoutEffect, useRef, useState } from 'react'
import * as Slot from 'radix-ui/slot'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { FullSpentBarContext } from './usage-meter'

type TriggerProps = React.HTMLAttributes<HTMLElement> & { ref?: React.RefCallback<HTMLElement> }
type SharedTooltip = {
  /** What the tooltip gives its trigger; bars pass their events on to it. */
  trigger: React.RefObject<TriggerProps>
  /** The bar the tooltip is for. */
  current: React.RefObject<object | null>
  setRead: React.Dispatch<React.SetStateAction<() => string>>
  release: () => void
}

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
  const trigger = useRef<TriggerProps>({})
  const current = useRef<object | null>(null)
  const [read, setRead] = useState<() => string>(() => String)
  const [releases, release] = React.useReducer((count: number) => count + 1, 0)
  const shared = React.useMemo(() => ({ trigger, current, setRead, release }), [])
  return (
    <UsageReadingSurfaceContext value={shared}>
      <FullSpentBarContext value>
        <TooltipProvider {...TIMING}>{children}</TooltipProvider>
      </FullSpentBarContext>
      {/* Why the key: a removed bar gets no leave event, so its tooltip and any wait go with it. */}
      <TooltipProvider key={releases} {...TIMING}>
        <Tooltip>
          <TooltipTrigger asChild>
            <SharedTrigger trigger={trigger} />
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6} className="whitespace-pre-line">
            {/* Why a component: it mounts, and so formats, only while the tooltip is open. */}
            <ReadingText read={read} />
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </UsageReadingSurfaceContext>
  )
}

function SharedTrigger({ trigger, ...props }: TriggerProps & Pick<SharedTooltip, 'trigger'>): null {
  useLayoutEffect(() => {
    trigger.current = props
  })
  return null
}

function ReadingText({ read }: { read: () => string }): string {
  return read()
}

type ReadingProps = {
  read: () => string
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
  shared: { trigger, current, setRead, release },
  read,
  children
}: ReadingProps & { shared: SharedTooltip }): React.JSX.Element {
  const bar = useRef(null)
  const show = (element: HTMLElement): void => {
    if (current.current !== bar) {
      current.current = bar
      trigger.current.ref?.(element)
      setRead(() => read)
    }
  }
  useLayoutEffect(() => {
    if (current.current === bar) {
      setRead(() => read)
    }
  }, [current, setRead, read])
  useLayoutEffect(
    () => () => {
      if (current.current === bar) {
        current.current = null
        release()
      }
    },
    [current, release]
  )
  return (
    <Slot.Root
      onPointerMove={(event) => {
        show(event.currentTarget)
        trigger.current.onPointerMove?.(event)
      }}
      onPointerLeave={(event) => trigger.current.onPointerLeave?.(event)}
      onPointerDown={(event) => trigger.current.onPointerDown?.(event)}
      onClick={(event) => trigger.current.onClick?.(event)}
      onFocus={(event) => {
        trigger.current.onFocus?.(event)
        if (!event.defaultPrevented) {
          show(event.currentTarget)
        }
      }}
      onBlur={(event) => trigger.current.onBlur?.(event)}
    >
      {children}
    </Slot.Root>
  )
}
