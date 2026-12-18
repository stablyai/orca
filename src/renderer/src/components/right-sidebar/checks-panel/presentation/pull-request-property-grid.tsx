import React, { createContext, useContext, useState } from 'react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'

export const GHOST_TRIGGER =
  '-mx-1.5 inline-flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-foreground hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent'
export const COUNT_PILL_STATIC =
  'my-0.5 inline-flex h-5 shrink-0 items-center rounded-full bg-secondary px-2 text-xs text-muted-foreground'
export const COUNT_PILL = `${COUNT_PILL_STATIC} cursor-pointer hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring`
export const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
const GRID_X = 16

const GridContext = createContext<HTMLDivElement | null>(null)

/** Icon-only label column: values start at one x on every row, right after the icon slot. */
export function PropertyGrid({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [grid, setGrid] = useState<HTMLDivElement | null>(null)
  return (
    <GridContext.Provider value={grid}>
      <TooltipProvider>
        <div ref={setGrid} className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2 px-4 py-2">
          {children}
        </div>
      </TooltipProvider>
    </GridContext.Provider>
  )
}

export function PropertyRow({
  icon,
  label,
  className,
  children
}: {
  icon: React.ReactNode
  label: string
  /** Block rows (lists under a first line) replace the wrapping inline layout. */
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            role="img"
            aria-label={label}
            className="flex h-7 items-center justify-center self-start text-muted-foreground [&_svg]:size-3.5 [&_svg]:shrink-0"
          >
            {icon}
          </span>
        </TooltipTrigger>
        <TooltipContent side="left" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <div
        className={cn(
          className ??
            'flex min-h-7 min-w-0 flex-wrap content-start items-center gap-x-1 py-0.5 text-xs text-foreground'
        )}
      >
        {children}
      </div>
    </>
  )
}

/** Floating surfaces open under their row at the grid's x and width, measured once per open. */
export function useGridAnchoredSurface() {
  const grid = useContext(GridContext)
  // Elements live in state, not refs, because handlers built during render read them.
  const [triggerEl, setTrigger] = useState<HTMLElement | null>(null)
  const [place, setPlace] = useState<{ alignOffset: number; width: number } | null>(null)
  const [open, setOpenState] = useState(false)
  const setOpen = (next: boolean) => {
    const box = grid?.getBoundingClientRect()
    const trigger = triggerEl?.getBoundingClientRect()
    if (next && box && trigger) {
      setPlace({ alignOffset: box.left + GRID_X - trigger.left, width: box.width - GRID_X * 2 })
    }
    setOpenState(next)
  }
  const contentProps = {
    align: 'start' as const,
    sideOffset: 4,
    alignOffset: place?.alignOffset ?? 0,
    style: place ? { width: place.width } : undefined,
    // A press on the row's own triggers toggles the surface instead of closing and reopening it.
    onPointerDownOutside: (event: { target: EventTarget | null; preventDefault: () => void }) => {
      if (event.target instanceof Node && triggerEl?.contains(event.target)) {
        event.preventDefault()
      }
    }
  }
  return { open, setOpen, setTrigger, contentProps }
}
