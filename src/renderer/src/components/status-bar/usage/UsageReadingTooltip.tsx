import React, { createContext, useContext, useEffect, useState } from 'react'
import * as Slot from 'radix-ui/slot'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { FullSpentBarContext } from './usage-meter'

const UsageReadingSurfaceContext = createContext(false)
const READING_DELAY_MS = 100

/** Whether usage readings show in tooltips here; chat and Settings keep browser titles. */
export function useUsageReadingSurface(): boolean {
  return useContext(UsageReadingSurfaceContext)
}

/** The status bar's usage area and its popovers: fast usage tooltips, and spent limits fill their bar. */
export function UsageReadingSurface({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <UsageReadingSurfaceContext value>
      <FullSpentBarContext value>
        <TooltipProvider delayDuration={READING_DELAY_MS} skipDelayDuration={300}>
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
  if (!useUsageReadingSurface()) {
    const { title, children } = props
    return title ? <Slot.Root title={title}>{children}</Slot.Root> : children
  }
  return account ? <AccountReading {...props} /> : <ReadingTooltip {...props} />
}

/** Only the hovered account reading needs a Radix stack, even in long, multi-window lists. */
function AccountReading(props: ReadingProps): React.JSX.Element {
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
          setHover('waiting')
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
  onLeave
}: ReadingProps & { onLeave?: () => void }): React.JSX.Element {
  return (
    <Tooltip defaultOpen={Boolean(onLeave)}>
      <TooltipTrigger asChild onPointerLeave={onLeave}>
        {children}
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6} className="whitespace-pre-line">
        {/* Why a component: it mounts, and so formats, only while the tooltip is open. */}
        <ReadingText read={read} />
      </TooltipContent>
    </Tooltip>
  )
}
