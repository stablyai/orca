import type React from 'react'
import { useCallback, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import { beginTabStripPointerGesture } from './tab-strip-pointer-gesture'
import {
  TAB_DEFAULT_WIDTH,
  TAB_MAX_WIDTH,
  TAB_MIN_WIDTH,
  TAB_RESIZE_KEYBOARD_STEP,
  clampTabWidth
} from '../../../../../shared/tab-strip-width'

const slotWidthListeners = new Map<Element, (width: number) => void>()
let sharedSlotResizeObserver: ResizeObserver | null = null

function observeSlotRenderedWidth(slot: HTMLElement, onWidth: (width: number) => void): () => void {
  const measured = Math.round(slot.getBoundingClientRect().width)
  if (measured > 0) {
    onWidth(measured)
  }
  if (typeof ResizeObserver === 'undefined') {
    return () => {}
  }
  slotWidthListeners.set(slot, onWidth)
  sharedSlotResizeObserver ??= new ResizeObserver((entries) => {
    for (const entry of entries) {
      const width = Math.round(entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width)
      if (width > 0) {
        slotWidthListeners.get(entry.target)?.(width)
      }
    }
  })
  sharedSlotResizeObserver.observe(slot)
  return () => {
    slotWidthListeners.delete(slot)
    sharedSlotResizeObserver?.unobserve(slot)
    if (slotWidthListeners.size === 0) {
      sharedSlotResizeObserver?.disconnect()
      sharedSlotResizeObserver = null
    }
  }
}

/** Right-edge grip that resizes its parent tab-strip slot; must be the slot's direct child. */
export function TabStripSlotResizeHandle({ tabId }: { tabId: string }): React.JSX.Element {
  const t = useTranslate()
  const storedWidth = useAppStore((s) => s.tabWidthsById?.[tabId])
  const setWidth = useCallback(
    (width: number) => appStoreActions.setTabWidth(tabId, width),
    [tabId]
  )
  const slotRef = useRef<HTMLElement | null>(null)
  const releaseGestureRef = useRef<(() => void) | null>(null)
  const unobserveWidthRef = useRef<(() => void) | null>(null)
  const [renderedWidth, setRenderedWidth] = useState<number | null>(null)
  const handleDraftWidthChange = useCallback((draft: number) => {
    if (draft > 0) {
      setRenderedWidth(Math.round(draft))
      return
    }
    const measured = slotRef.current ? Math.round(slotRef.current.getBoundingClientRect().width) : 0
    setRenderedWidth(measured > 0 ? measured : null)
  }, [])
  const handleResizeEnd = useCallback(() => {
    if (slotRef.current) {
      delete slotRef.current.dataset.tabResizing
    }
    releaseGestureRef.current?.()
    releaseGestureRef.current = null
  }, [])
  const { setContainer, isResizing, onResizeStart } = useSidebarResize<HTMLElement>({
    isOpen: true,
    width: storedWidth ?? 0,
    minWidth: TAB_MIN_WIDTH,
    maxWidth: TAB_MAX_WIDTH,
    deltaSign: 1,
    setWidth,
    onDraftWidthChange: handleDraftWidthChange,
    measureStartSize: (slot) => {
      releaseGestureRef.current?.()
      releaseGestureRef.current = beginTabStripPointerGesture(false)
      const start = clampTabWidth(slot.getBoundingClientRect().width)
      slot.style.width = `${start}px`
      slot.dataset.tabResizing = ''
      return start
    },
    applyRenderedSize: (slot, size) => {
      slot.style.width = size > 0 ? `${size}px` : ''
    },
    onResizeEnd: handleResizeEnd
  })
  const attachToSlot = useCallback(
    (handle: HTMLDivElement | null) => {
      const prev = slotRef.current
      const next = handle?.parentElement ?? null
      if (prev !== next) {
        unobserveWidthRef.current?.()
        unobserveWidthRef.current = next ? observeSlotRenderedWidth(next, setRenderedWidth) : null
        if (prev) {
          prev.style.width = ''
          delete prev.dataset.tabResizing
        }
        if (!next) {
          releaseGestureRef.current?.()
          releaseGestureRef.current = null
        }
      }
      slotRef.current = next
      setContainer(next)
    },
    [setContainer]
  )

  const handleMouseDown = (event: React.MouseEvent): void => {
    event.stopPropagation()
    if (event.button !== 0) {
      return
    }
    // The drag overlay swallows the second click, so a native dblclick never reaches this element.
    if (event.detail >= 2) {
      event.preventDefault()
      appStoreActions.setTabWidth(tabId, null)
      return
    }
    onResizeStart(event)
  }

  // WAI-ARIA window splitter: arrows move the edge, Enter restores the default.
  const handleKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      appStoreActions.setTabWidth(tabId, null)
      return
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const current = slotRef.current?.getBoundingClientRect().width ?? TAB_DEFAULT_WIDTH
    const step = TAB_RESIZE_KEYBOARD_STEP * (event.shiftKey ? 4 : 1)
    appStoreActions.setTabWidth(
      tabId,
      clampTabWidth(current + (event.key === 'ArrowLeft' ? -step : step))
    )
  }

  return (
    <div
      ref={attachToSlot}
      role="separator"
      aria-orientation="vertical"
      aria-valuenow={renderedWidth ?? storedWidth ?? TAB_DEFAULT_WIDTH}
      aria-valuemin={TAB_MIN_WIDTH}
      aria-valuemax={TAB_MAX_WIDTH}
      tabIndex={0}
      aria-label={t('tabResizeHandle.label', 'Resize tab')}
      title={t(
        'tabResizeHandle.hint',
        'Drag or use the arrow keys to resize. Double-click or press Enter to reset.'
      )}
      data-tab-resize-handle=""
      className="group/tab-resize absolute -right-1 top-1/2 z-20 flex h-pill w-2 -translate-y-1/2 cursor-col-resize justify-center outline-none [-webkit-app-region:no-drag]"
      onMouseDown={handleMouseDown}
      onKeyDown={handleKeyDown}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <div
        className={cn(
          'h-full w-px bg-transparent transition-colors group-hover/tab-resize:bg-ring/50 group-focus-visible/tab-resize:bg-ring',
          isResizing && 'bg-ring'
        )}
      />
    </div>
  )
}
