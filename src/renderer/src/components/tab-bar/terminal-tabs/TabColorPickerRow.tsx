import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { motionSafeScrollBehavior } from '@/hooks/theme/usePrefersReducedMotion'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { bindTabStripContentResizeObservers } from '../strip/tab-strip-content-resize-observers'
import {
  EMPTY_TAB_STRIP_OVERFLOW_STATE,
  computeTabStripOverflowState,
  getTabStripScrollMaskClassName,
  sameTabStripOverflowState
} from '../strip/tab-strip-scroll-metrics'

const SWATCH_STEP_PX = 24
const EDGE_CLEARANCE_PX = 22
const TRACK_INSET_PX = 4

const TAB_COLORS = [
  {
    get label() {
      return translate('auto.components.tab.bar.SortableTabContextMenu.20baa43c05', 'None')
    },
    value: null
  },
  {
    get label() {
      return translate('auto.components.tab.bar.SortableTabContextMenu.cb3eadefd2', 'Blue')
    },
    value: '#3b82f6'
  },
  {
    get label() {
      return translate('auto.components.tab.bar.SortableTabContextMenu.c2d8b0991f', 'Purple')
    },
    value: '#a855f7'
  },
  {
    get label() {
      return translate('auto.components.tab.bar.SortableTabContextMenu.03cf6dab1a', 'Pink')
    },
    value: '#ec4899'
  },
  {
    get label() {
      return translate('auto.components.tab.bar.SortableTabContextMenu.620aec6729', 'Red')
    },
    value: '#ef4444'
  },
  {
    get label() {
      return translate('auto.components.tab.bar.SortableTabContextMenu.a47629b3cf', 'Orange')
    },
    value: '#f97316'
  },
  {
    get label() {
      return translate('auto.components.tab.bar.SortableTabContextMenu.69682e2ce4', 'Yellow')
    },
    value: '#eab308'
  },
  {
    get label() {
      return translate('auto.components.tab.bar.SortableTabContextMenu.be905e9b0a', 'Green')
    },
    value: '#22c55e'
  },
  {
    get label() {
      return translate('auto.components.tab.bar.SortableTabContextMenu.845576bed1', 'Teal')
    },
    value: '#14b8a6'
  },
  {
    get label() {
      return translate('auto.components.tab.bar.SortableTabContextMenu.7703990447', 'Gray')
    },
    value: '#9ca3af'
  }
] as const

type TabColorEntry = (typeof TAB_COLORS)[number]

function ColorStripEdgeButton({
  direction,
  label,
  onPage
}: {
  direction: -1 | 1
  label: string
  onPage: (direction: -1 | 1, keyboard: boolean) => void
}): React.JSX.Element {
  const Chevron = direction === -1 ? ChevronLeft : ChevronRight
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      className={cn(
        'pointer-events-auto absolute inset-y-0 z-10 grid w-5 cursor-pointer place-items-center text-popover-foreground/75 outline-none transition-opacity hover:text-popover-foreground focus-visible:rounded focus-visible:ring-1 focus-visible:ring-ring',
        direction === -1 ? 'left-0 justify-items-start pl-0.5' : 'right-0 justify-items-end pr-0.5'
      )}
      onPointerDown={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
      onClick={(event) => {
        event.stopPropagation()
        onPage(direction, event.detail === 0)
      }}
    >
      <Chevron aria-hidden className="size-3 stroke-[2.25] drop-shadow-[0_0_3px_var(--popover)]" />
    </button>
  )
}

function handleSwatchKeyDown(event: React.KeyboardEvent<HTMLElement>): void {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return
  }

  const swatch = event.currentTarget
  let target: Element | null | undefined
  if (event.key === 'ArrowLeft') {
    target = swatch.previousElementSibling
  } else if (event.key === 'ArrowRight') {
    target = swatch.nextElementSibling
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    // The color strip is the last row. Move vertically past the whole strip.
    const items = swatch
      .closest('[role="menu"]')
      ?.querySelectorAll<HTMLElement>(
        '[role^="menuitem"]:not([data-disabled], [data-variant="swatch"])'
      )
    target = event.key === 'ArrowUp' ? items?.item(items.length - 1) : items?.[0]
  }

  if (target instanceof HTMLElement) {
    event.preventDefault()
    target.focus()
  }
}

export function TabColorPickerRow({
  selectedColor,
  onSelectColor
}: {
  selectedColor: string | null | undefined
  onSelectColor: (color: string | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const rowRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const wheelDestinationRef = useRef<number | null>(null)
  const [overflow, setOverflow] = useState(EMPTY_TAB_STRIP_OVERFLOW_STATE)
  const [hoveredColor, setHoveredColor] = useState<TabColorEntry | null>(null)

  const syncOverflow = useCallback((): void => {
    const track = trackRef.current
    if (!track) {
      return
    }
    const next = computeTabStripOverflowState(track)
    setOverflow((current) => (sameTabStripOverflowState(current, next) ? current : next))
  }, [])

  const revealSwatch = useCallback(
    (index: number, instant: boolean): void => {
      const track = trackRef.current
      const swatch = track?.children.item(index)
      if (!track || !(swatch instanceof HTMLElement)) {
        return
      }
      const max = Math.max(0, track.scrollWidth - track.clientWidth)
      if (max <= 1) {
        return
      }
      const left = track.scrollLeft
      const width = track.clientWidth
      const start = swatch.offsetLeft
      const end = start + swatch.offsetWidth
      const clearLeft = left + (left > 1 ? EDGE_CLEARANCE_PX : TRACK_INSET_PX)
      const clearRight = left + width - (left < max - 1 ? EDGE_CLEARANCE_PX : TRACK_INSET_PX)

      let target: number | null = null
      if (start < clearLeft) {
        target = Math.max(0, start - EDGE_CLEARANCE_PX)
      } else if (end > clearRight) {
        target = Math.min(max, end + EDGE_CLEARANCE_PX - width)
      }
      if (target !== null) {
        wheelDestinationRef.current = instant ? null : target
        track.scrollTo({
          left: target,
          behavior: instant ? 'instant' : motionSafeScrollBehavior()
        })
        if (instant) {
          syncOverflow()
        }
      }
    },
    [syncOverflow]
  )

  useLayoutEffect(() => {
    const track = trackRef.current
    if (!track) {
      return
    }
    const selectedIndex = TAB_COLORS.findIndex((color) => color.value === (selectedColor ?? null))
    if (selectedIndex !== -1) {
      revealSwatch(selectedIndex, true)
    }
    syncOverflow()
  }, [revealSwatch, selectedColor, syncOverflow])

  useEffect(() => {
    const row = rowRef.current
    const track = trackRef.current
    if (!row || !track) {
      return
    }
    const onScrollEnd = (): void => {
      wheelDestinationRef.current = null
    }
    const onWheel = (event: WheelEvent): void => {
      if (!event.cancelable || event.ctrlKey || event.metaKey) {
        return
      }
      const max = track.scrollWidth - track.clientWidth
      if (max <= 1) {
        return
      }
      const { deltaX, deltaY, deltaMode } = event
      const horizontal = Math.abs(deltaX) >= Math.abs(deltaY)
      if (horizontal && event.target instanceof Node && track.contains(event.target)) {
        wheelDestinationRef.current = null
        return
      }
      const unit = deltaMode === WheelEvent.DOM_DELTA_LINE ? SWATCH_STEP_PX : track.clientWidth
      const delta =
        (horizontal ? deltaX : deltaY) * (deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : unit)
      const left = track.scrollLeft
      const destination = wheelDestinationRef.current
      // Reverse direction from the current scroll position even mid-animation.
      const base = destination !== null && (destination - left) * delta > 0 ? destination : left
      const next = Math.min(max, Math.max(0, base + delta))
      if (next === left) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      wheelDestinationRef.current = next
      track.scrollTo({ left: next, behavior: motionSafeScrollBehavior() })
    }

    const unbindResize = bindTabStripContentResizeObservers(track, syncOverflow)
    track.addEventListener('scroll', syncOverflow, { passive: true })
    track.addEventListener('scrollend', onScrollEnd)
    row.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      unbindResize()
      track.removeEventListener('scroll', syncOverflow)
      track.removeEventListener('scrollend', onScrollEnd)
      row.removeEventListener('wheel', onWheel)
    }
  }, [syncOverflow])

  const pageSwatches = (direction: -1 | 1, keyboard: boolean): void => {
    const track = trackRef.current
    if (!track) {
      return
    }
    const max = Math.max(0, track.scrollWidth - track.clientWidth)
    const step = Math.max(1, Math.floor(track.clientWidth / SWATCH_STEP_PX) - 2) * SWATCH_STEP_PX
    const target = Math.max(0, Math.min(max, track.scrollLeft + step * direction))
    wheelDestinationRef.current = keyboard ? null : target
    track.scrollTo({
      left: target,
      behavior: keyboard ? 'instant' : motionSafeScrollBehavior()
    })
    if (keyboard) {
      syncOverflow()
    }
  }

  const activeColor = TAB_COLORS.find((color) => color.value === (selectedColor ?? null)) ?? null
  const displayedLabel = hoveredColor
    ? hoveredColor.label
    : activeColor?.value
      ? activeColor.label
      : null

  return (
    // Zero intrinsic width so the swatch strip stretches to the menu's rows instead of widening it.
    <div ref={rowRef} className="w-0 min-w-full px-2.5 pt-1.5 pb-1">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-2xs font-semibold text-muted-foreground">
          {t('auto.components.tab.bar.SortableTabContextMenu.35e8892fd0', 'Tab Color')}
        </span>
        {displayedLabel ? (
          <span
            className={cn(
              'truncate text-2xs font-medium transition-colors duration-100',
              hoveredColor ? 'text-popover-foreground/90' : 'text-muted-foreground/80'
            )}
          >
            {displayedLabel}
          </span>
        ) : null}
      </div>
      <div className="relative -mx-1 flex h-[26px] items-center">
        {overflow.canScrollStart ? (
          <ColorStripEdgeButton
            direction={-1}
            label={t(
              'components.tab.bar.SortableTabContextMenu.scrollColorsLeft',
              'Scroll colors left'
            )}
            onPage={pageSwatches}
          />
        ) : null}
        <div
          ref={trackRef}
          data-tab-color-track=""
          className={cn(
            'scrollbar-none flex size-full items-center gap-2 overflow-x-auto overflow-y-hidden overscroll-x-contain px-1',
            getTabStripScrollMaskClassName(overflow)
          )}
        >
          {TAB_COLORS.map((color, index) => {
            const isSelected = (selectedColor ?? null) === color.value
            return (
              <ContextMenuItem
                key={color.value ?? 'none'}
                variant="swatch"
                aria-label={color.label}
                data-selected={isSelected}
                data-empty={color.value === null}
                onKeyDown={handleSwatchKeyDown}
                style={color.value ? { backgroundColor: color.value } : undefined}
                onPointerEnter={() => setHoveredColor(color)}
                onPointerLeave={() =>
                  setHoveredColor((current) => (current === color ? null : current))
                }
                onFocus={(event) => {
                  setHoveredColor(color)
                  if (event.currentTarget.matches(':focus-visible')) {
                    revealSwatch(index, false)
                  }
                }}
                onBlur={() => setHoveredColor((current) => (current === color ? null : current))}
                onSelect={() => {
                  onSelectColor(color.value)
                }}
              >
                {color.value === null ? (
                  <span className="absolute block h-px w-3 rotate-45 bg-muted-foreground/80" />
                ) : null}
              </ContextMenuItem>
            )
          })}
        </div>
        {overflow.canScrollEnd ? (
          <ColorStripEdgeButton
            direction={1}
            label={t(
              'components.tab.bar.SortableTabContextMenu.scrollColorsRight',
              'Scroll colors right'
            )}
            onPage={pageSwatches}
          />
        ) : null}
      </div>
    </div>
  )
}
