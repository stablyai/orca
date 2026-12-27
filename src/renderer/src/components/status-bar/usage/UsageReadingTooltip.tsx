import React, { createContext, useContext } from 'react'
import * as Slot from 'radix-ui/slot'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { FullSpentBarContext } from './usage-meter'

const UsageReadingSurfaceContext = createContext(false)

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
        <TooltipProvider delayDuration={100} skipDelayDuration={300}>
          {children}
        </TooltipProvider>
      </FullSpentBarContext>
    </UsageReadingSurfaceContext>
  )
}

function ReadingText({ read }: { read: () => string }): string {
  return read()
}

/** Wraps one chip, line or row with its exact reading; elsewhere the element gets `title` instead. */
export function UsageReadingTooltip({
  read,
  title,
  children
}: {
  read: () => string
  title?: string | null
  children: React.ReactElement
}): React.JSX.Element {
  if (!useUsageReadingSurface()) {
    return title ? <Slot.Root title={title}>{children}</Slot.Root> : children
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={6} className="whitespace-pre-line">
        {/* Why a component: it mounts, and so formats, only while the tooltip is open. */}
        <ReadingText read={read} />
      </TooltipContent>
    </Tooltip>
  )
}
