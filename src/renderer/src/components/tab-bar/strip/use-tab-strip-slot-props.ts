import { createContext, useContext, useLayoutEffect, useRef } from 'react'
import { cn } from '@/lib/class-names'
import { useTabDragActive } from '../../tab-group/drag/tab-drag-context'
import { TAB_CONTAINER_WIDTH_CLASSES, TAB_RENAME_WIDTH_CLASSES } from './tab-width-rules'

export const TabStripFocusContext = createContext<{
  fallbackId: string | null
  focusedId: string | null
  setFocusedId: React.Dispatch<React.SetStateAction<string | null>>
} | null>(null)

type TabStripSlotProps = {
  onFocusCapture: React.FocusEventHandler<HTMLDivElement>
  onBlurCapture: React.FocusEventHandler<HTMLDivElement>
  className: string
  'data-tab-strip-slot': string
  'data-active-tab-dock': '' | undefined
}

/** Dock the active slot at viewport edges except during drag, when overlapping rects would corrupt drop targets. */
export function useTabStripSlotProps(
  tabId: string,
  isActive: boolean
): {
  slotProps: TabStripSlotProps
  tabStop: boolean
  actionTabIndex: number
} {
  const focus = useContext(TabStripFocusContext)
  const setFocusedId = focus?.setFocusedId
  const hasFocus = focus?.focusedId === tabId
  const focusedSlot = useRef<HTMLDivElement | null>(null)
  // Removing the focused control or its entire slot can skip blur.
  useLayoutEffect(() => {
    if (hasFocus && !focusedSlot.current?.contains(document.activeElement)) {
      setFocusedId?.(null)
    }
  })
  useLayoutEffect(() => {
    return () => {
      if (focusedSlot.current) {
        setFocusedId?.((id) => (id === tabId ? null : id))
      }
    }
  }, [setFocusedId, tabId])
  const isTabDragActive = useTabDragActive()
  const docks = isActive && !isTabDragActive
  return {
    // Both directions enter at a title. Keep it reachable from its own controls until focus leaves.
    tabStop: focus?.focusedId == null ? isActive || tabId === focus?.fallbackId : hasFocus,
    actionTabIndex: hasFocus ? 0 : -1,
    slotProps: {
      onFocusCapture(event) {
        if (event.currentTarget.contains(event.target)) {
          focusedSlot.current = event.currentTarget
          setFocusedId?.(tabId)
        }
      },
      onBlurCapture(event) {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          focusedSlot.current = null
          setFocusedId?.(null)
        }
      },
      // Docking styles live in main.css, scoped to an enabled strip scroller.
      className: cn(
        'flex h-full items-center',
        TAB_CONTAINER_WIDTH_CLASSES,
        TAB_RENAME_WIDTH_CLASSES
      ),
      'data-tab-strip-slot': tabId,
      'data-active-tab-dock': docks ? '' : undefined
    }
  }
}
