import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'

const HOVER_OPEN_DELAY_MS = 300

export function isSidebarLabelTruncated(
  element: Pick<HTMLElement, 'clientWidth' | 'scrollWidth'> &
    Partial<Pick<HTMLElement, 'clientHeight' | 'scrollHeight'>>,
  options?: { checkVerticalTruncation?: boolean }
): boolean {
  if (element.scrollWidth > element.clientWidth) {
    return true
  }
  if (
    options?.checkVerticalTruncation &&
    element.scrollHeight !== undefined &&
    element.clientHeight !== undefined
  ) {
    return element.scrollHeight > element.clientHeight + 1
  }
  return false
}

type TruncatedSidebarLabelVariant = 'default' | 'meta' | 'shortcutTitle'

const VARIANT_CLASS_NAMES: Readonly<Record<TruncatedSidebarLabelVariant, string>> = {
  default: 'block min-w-0 truncate',
  // Why: a 1em line box crops CJK glyphs; the negative margin keeps the taller box from growing the row.
  meta: 'block min-w-0 truncate -my-0.5 text-[11px] leading-3.75 text-muted-foreground',
  shortcutTitle:
    'block min-w-0 truncate text-sm @max-[416px]/shortcut-row:whitespace-normal @max-[416px]/shortcut-row:line-clamp-2'
}

type TruncatedSidebarLabelProps = {
  variant?: TruncatedSidebarLabelVariant
  text: string
  className?: string
  tooltipEnabled?: boolean
  tooltipSide?: 'top' | 'right' | 'bottom' | 'left'
  tooltipSideOffset?: number
  checkVerticalTruncation?: boolean
}

export function TruncatedSidebarLabel({
  text,
  className,
  variant = 'default',
  tooltipEnabled = true,
  tooltipSide = 'right',
  tooltipSideOffset = 8,
  checkVerticalTruncation = false
}: TruncatedSidebarLabelProps): React.JSX.Element {
  const nodeRef = useRef<HTMLSpanElement | null>(null)
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [tooltipMounted, setTooltipMounted] = useState(false)
  const [open, setOpen] = useState(false)

  const clearHoverTimer = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
  }, [])

  useEffect(() => clearHoverTimer, [clearHoverTimer])

  // Measure truncation lazily on hover/focus instead of attaching a ResizeObserver to every sidebar card.
  const handlePointerEnter = useCallback(() => {
    const node = nodeRef.current
    if (!node || !isSidebarLabelTruncated(node, { checkVerticalTruncation })) {
      return
    }
    setTooltipMounted(true)
    clearHoverTimer()
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null
      const current = nodeRef.current
      if (current && isSidebarLabelTruncated(current, { checkVerticalTruncation })) {
        setOpen(true)
      }
    }, HOVER_OPEN_DELAY_MS)
  }, [checkVerticalTruncation, clearHoverTimer])

  const handlePointerLeave = useCallback(() => {
    clearHoverTimer()
  }, [clearHoverTimer])

  const handleFocus = useCallback(() => {
    const node = nodeRef.current
    if (!node || !isSidebarLabelTruncated(node, { checkVerticalTruncation })) {
      return
    }
    setTooltipMounted(true)
    setOpen(true)
  }, [checkVerticalTruncation])

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      clearHoverTimer()
      if (!nextOpen) {
        setOpen(false)
        return
      }
      const node = nodeRef.current
      setOpen(Boolean(node && isSidebarLabelTruncated(node, { checkVerticalTruncation })))
    },
    [checkVerticalTruncation, clearHoverTimer]
  )

  const label = (
    <span
      ref={nodeRef}
      className={cn(VARIANT_CLASS_NAMES[variant], className)}
      onPointerEnter={tooltipEnabled && !tooltipMounted ? handlePointerEnter : undefined}
      onPointerLeave={tooltipEnabled && !tooltipMounted ? handlePointerLeave : undefined}
      onFocus={tooltipEnabled && !tooltipMounted ? handleFocus : undefined}
    >
      {text}
    </span>
  )

  if (!tooltipEnabled || !tooltipMounted) {
    return label
  }

  return (
    <Tooltip open={open} onOpenChange={handleOpenChange}>
      <TooltipTrigger asChild>{label}</TooltipTrigger>
      <TooltipContent
        side={tooltipSide}
        sideOffset={tooltipSideOffset}
        className="max-w-80 whitespace-normal break-all text-left"
      >
        {text}
      </TooltipContent>
    </Tooltip>
  )
}
