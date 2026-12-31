import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import * as Slot from 'radix-ui/slot'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { FullSpentBarContext } from './usage-meter'

type ReadingTiming = {
  shouldSkipDelay: () => boolean
  markClosed: () => void
}

const UsageReadingSurfaceContext = createContext<ReadingTiming | null>(null)
const READING_DELAY_MS = 100
const READING_SKIP_MS = 300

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
  const skipUntil = useRef(0)
  const timing = useMemo<ReadingTiming>(
    () => ({
      shouldSkipDelay: () => performance.now() < skipUntil.current,
      markClosed: () => {
        skipUntil.current = performance.now() + READING_SKIP_MS
      }
    }),
    []
  )
  return (
    <UsageReadingSurfaceContext value={timing}>
      <FullSpentBarContext value>
        <TooltipProvider delayDuration={READING_DELAY_MS} skipDelayDuration={READING_SKIP_MS}>
          {children}
        </TooltipProvider>
      </FullSpentBarContext>
    </UsageReadingSurfaceContext>
  )
}

function ReadingText({ read }: { read: () => string }): string {
  return read()
}

type ReadingProps = {
  read: () => string
  title?: string | null
  children: React.ReactElement
}

export function UsageReadingTooltip({
  account = false,
  ...props
}: ReadingProps & { account?: boolean }): React.JSX.Element {
  const timing = useContext(UsageReadingSurfaceContext)
  if (!timing) {
    const { title, children } = props
    return title ? <Slot.Root title={title}>{children}</Slot.Root> : children
  }
  const Reading = account ? AccountReading : ReadingTooltip
  return <Reading {...props} timing={timing} />
}

type SurfaceReadingProps = ReadingProps & { timing: ReadingTiming }

/** Only the hovered account reading needs a Radix stack, even in long, multi-window lists. */
function AccountReading(props: SurfaceReadingProps): React.JSX.Element {
  const [hover, setHover] = useState<'idle' | 'waiting' | 'open'>('idle')
  useEffect(() => {
    if (hover !== 'waiting') {
      return
    }
    const timer = setTimeout(() => {
      setHover((state) => (state === 'waiting' ? 'open' : state))
    }, READING_DELAY_MS)
    return () => clearTimeout(timer)
  }, [hover])

  const cancel = (): void => setHover('idle')
  if (hover === 'open') {
    return <ReadingTooltip {...props} onLeave={cancel} />
  }
  return (
    <Slot.Root
      onPointerEnter={(event) => {
        if (event.pointerType !== 'touch' && !event.buttons) {
          setHover(props.timing.shouldSkipDelay() ? 'open' : 'waiting')
        }
      }}
      onPointerDown={cancel}
      onPointerLeave={cancel}
    >
      {props.children}
    </Slot.Root>
  )
}

function ReadingTooltip({
  read,
  children,
  timing,
  onLeave
}: SurfaceReadingProps & { onLeave?: () => void }): React.JSX.Element {
  const close = (): void => {
    timing.markClosed()
    onLeave?.()
  }
  return (
    <Tooltip
      defaultOpen={Boolean(onLeave)}
      onOpenChange={(open) => {
        if (!open) {
          close()
        }
      }}
    >
      <TooltipTrigger
        asChild
        onPointerLeave={(event) => {
          // Adjacent enter can run before Radix reports the close.
          const state = event.currentTarget.dataset.state
          if (onLeave || state === 'instant-open' || state === 'delayed-open') {
            close()
          }
        }}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6} className="whitespace-pre-line">
        {/* Why a component: it mounts, and so formats, only while the tooltip is open. */}
        <ReadingText read={read} />
      </TooltipContent>
    </Tooltip>
  )
}
