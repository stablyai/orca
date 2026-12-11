import React, { useCallback, useLayoutEffect, useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { observeElementResize } from '@/lib/dom/shared-resize-observer'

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
  const nodeRef = React.useRef<HTMLSpanElement | null>(null)
  const stopObservingRef = React.useRef<(() => void) | null>(null)
  const [truncated, setTruncated] = useState(false)

  const measureTruncated = useCallback(
    (element: HTMLSpanElement | null) => {
      const nextTruncated =
        tooltipEnabled && element
          ? isSidebarLabelTruncated(element, { checkVerticalTruncation })
          : false
      setTruncated((current) => (current === nextTruncated ? current : nextTruncated))
    },
    [checkVerticalTruncation, tooltipEnabled]
  )

  const handleRef = useCallback(
    (node: HTMLSpanElement | null): void => {
      stopObservingRef.current?.()
      stopObservingRef.current = null

      nodeRef.current = node
      if (!node || !tooltipEnabled) {
        if (!tooltipEnabled) {
          setTruncated((current) => (current ? false : current))
        } else {
          measureTruncated(null)
        }
        return
      }

      const updateTruncated = () => measureTruncated(node)
      if (typeof ResizeObserver === 'undefined') {
        window.addEventListener('resize', updateTruncated)
        stopObservingRef.current = () => window.removeEventListener('resize', updateTruncated)
        return
      }

      stopObservingRef.current = observeElementResize(node, updateTruncated)
    },
    [measureTruncated, tooltipEnabled]
  )

  // Text can change scrollWidth without firing ResizeObserver; remeasure without remounting the observer.
  useLayoutEffect(() => {
    if (!tooltipEnabled) {
      setTruncated((current) => (current ? false : current))
      return
    }
    measureTruncated(nodeRef.current)
  }, [measureTruncated, text, tooltipEnabled])

  const label = (
    <span ref={handleRef} className={cn(VARIANT_CLASS_NAMES[variant], className)}>
      {text}
    </span>
  )

  if (!tooltipEnabled || !truncated) {
    return label
  }

  return (
    <Tooltip>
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
