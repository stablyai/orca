// The floating sheet shared by `overlay` and layer `picker`s: placement, size, optional modal backdrop, outside presses.
import { useEffect, useRef } from 'react'
import { cn } from '@/lib/class-names'
import { useTspLayerPlacement, type TspLayerTarget } from './tsp-layer-placement'

export type TspSheetAnchor = 'center' | 'top' | 'bottom' | TspLayerTarget
export type TspSheetSize = 'sm' | 'md' | 'lg' | 'full' | number
export type TspSheetSide = 'left' | 'right' | 'bottom'

const SIZE_WIDTH_CLASS: Readonly<Record<'sm' | 'md' | 'lg', string>> = {
  sm: 'w-[min(24rem,calc(100%-1.5rem))]',
  md: 'w-[min(38rem,calc(100%-1.5rem))]',
  lg: 'w-[min(52rem,calc(100%-1.5rem))]'
}

const SIDE_CLASS: Readonly<Record<TspSheetSide, string>> = {
  right: 'inset-y-2 right-2 w-[min(26rem,calc(100%-1rem))]',
  left: 'inset-y-2 left-2 w-[min(26rem,calc(100%-1rem))]',
  bottom: 'inset-x-2 bottom-2 max-h-[60%]'
}

// Px between a sheet and the dock or node it rises from.
const GAP = 8

export const TSP_SHEET_FRAME_CLASS =
  'flex flex-col overflow-hidden rounded-xl border border-floating-border bg-popover text-popover-foreground shadow-floating'

function placementClass(anchor: TspSheetAnchor, size: TspSheetSize, side?: TspSheetSide): string {
  if (size === 'full') {
    return 'inset-2'
  }
  if (side) {
    return SIDE_CLASS[side]
  }
  const width = typeof size === 'number' ? '' : SIZE_WIDTH_CLASS[size]
  if (anchor === 'center') {
    return cn(width, 'top-1/2 left-1/2 max-h-[calc(100%-2rem)] -translate-1/2')
  }
  if (anchor === 'top') {
    return cn(width, 'top-[8%] left-1/2 max-h-[84%] -translate-x-1/2')
  }
  return cn(width, 'bottom-3 left-1/2 max-h-[calc(100%-1.5rem)] -translate-x-1/2')
}

export function TspLayerSheet({
  nodeId,
  kind,
  anchor,
  size,
  side,
  modal,
  label,
  onOutside,
  className,
  children
}: {
  nodeId: string
  kind: string
  anchor: TspSheetAnchor
  size: TspSheetSize
  side?: TspSheetSide
  modal: boolean
  label?: string
  onOutside?: () => void
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  const sheetRef = useRef<HTMLDivElement>(null)
  const target: TspLayerTarget | undefined =
    typeof anchor === 'object'
      ? anchor
      : anchor === 'bottom' && !side
        ? { type: 'dock' }
        : undefined
  const placement = useTspLayerPlacement(sheetRef, size === 'full' ? undefined : target)

  // A modeless sheet hears outside presses itself; the dock composer is not "outside".
  useEffect(() => {
    if (modal || !onOutside) {
      return
    }
    const onPointerDown = (event: PointerEvent): void => {
      const element = event.target instanceof Element ? event.target : null
      if (
        element &&
        !sheetRef.current?.contains(element) &&
        !element.closest('[data-tsp-dock]') &&
        sheetRef.current?.closest('[data-tsp-surface]')?.contains(element)
      ) {
        onOutside()
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [modal, onOutside])

  const style: React.CSSProperties = {}
  if (typeof size === 'number') {
    const share = `${Math.round(Math.max(0.2, Math.min(1, size)) * 100)}%`
    style.width = share
    style.maxHeight = share
  }
  if (placement) {
    const bottom = placement.bottom !== undefined ? placement.bottom + GAP : undefined
    style.bottom = bottom
    style.top = placement.top
    style.maxHeight = `min(36rem, calc(100% - ${(bottom ?? placement.top ?? 0) + 16}px))`
    if (target?.type === 'dock' && placement.width) {
      // Rises from the composer: centred on it, never wider than it.
      style.left = placement.left + placement.width / 2
      style.maxWidth = placement.width
    } else if (target?.type !== 'dock') {
      style.left = placement.left
      style.maxWidth = placement.width
      // Tailwind v4 centres with the `translate` property, which `transform: none` does not cancel.
      style.translate = 'none'
    }
  }

  const sheet = (
    <div
      ref={sheetRef}
      role={modal ? 'dialog' : 'group'}
      aria-modal={modal || undefined}
      aria-label={label}
      data-tsp-id={modal ? undefined : nodeId}
      data-tsp-kind={modal ? undefined : kind}
      className={cn(
        // No enter animation: a hidden pane's renderer never runs it, leaving the sheet invisible.
        'absolute',
        TSP_SHEET_FRAME_CLASS,
        placementClass(anchor, size, side),
        placement && target?.type !== 'dock' && 'max-w-[calc(100%-1rem)]',
        className
      )}
      style={style}
      onMouseDown={(event) => {
        // Text stays selectable; everything else keeps the terminal's keyboard focus.
        if (!(event.target instanceof Element) || !event.target.closest('[data-tsp-selectable]')) {
          event.preventDefault()
        }
      }}
    >
      {children}
    </div>
  )
  if (!modal) {
    return sheet
  }
  return (
    <div
      data-tsp-id={nodeId}
      data-tsp-kind={kind}
      className="absolute inset-0 bg-black/20 dark:bg-black/40"
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onOutside?.()
        }
      }}
    >
      {sheet}
    </div>
  )
}
