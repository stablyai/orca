import { useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react'
import {
  isTabStripPointerGestureActive,
  isTabStripPointerGestureRevealOnRelease,
  onTabStripPointerGestureRelease
} from './tab-strip-pointer-gesture'
import { findTabStripSlot, revealTabStripSlot } from './tab-strip-slot-geometry'
import { useTabStripFrame } from './use-tab-strip-frame'
import { isTabStripScrolledToEnd } from './tab-strip-scroll-controls'

export function useRevealFocusedTabStripSlot({
  activeDockSlotId,
  activeVisibleTabId,
  isFocused,
  tabStripRef,
  tabClosedThisCommitRef,
  tabCloseGenerationRef,
  stickToEndRef,
  recordScrollAnchor,
  updateTabStripOverflowState
}: {
  activeDockSlotId: string | null
  activeVisibleTabId: string | null
  isFocused: boolean | undefined
  tabStripRef: RefObject<HTMLDivElement | null>
  tabClosedThisCommitRef: MutableRefObject<boolean>
  tabCloseGenerationRef: MutableRefObject<number>
  stickToEndRef: MutableRefObject<boolean>
  recordScrollAnchor: () => void
  updateTabStripOverflowState: () => void
}): void {
  const scheduleFrame = useTabStripFrame()
  const previousFocusRef = useRef(isFocused)

  useLayoutEffect(() => {
    if (!tabStripRef.current) {
      return
    }
    const focusChanged = previousFocusRef.current !== isFocused
    previousFocusRef.current = isFocused
    if (focusChanged && !isFocused) {
      recordScrollAnchor()
      return
    }
    const revealFocusedSlot = (): (() => void) | undefined => {
      const strip = tabStripRef.current
      const activeSlotId = activeDockSlotId ?? activeVisibleTabId
      const activeSlot = strip && activeSlotId && findTabStripSlot(strip, activeSlotId)
      if (!strip || !activeSlot) {
        recordScrollAnchor()
        return
      }
      revealTabStripSlot(strip, activeSlot)
      stickToEndRef.current = isTabStripScrolledToEnd(strip)
      recordScrollAnchor()
      return scheduleFrame(updateTabStripOverflowState)
    }
    const dragging = isTabStripPointerGestureActive()
    if (!dragging && !tabClosedThisCommitRef.current) {
      return revealFocusedSlot()
    }
    recordScrollAnchor()
    const cancel = scheduleFrame(updateTabStripOverflowState)
    if (!dragging || !isTabStripPointerGestureRevealOnRelease() || tabClosedThisCommitRef.current) {
      return cancel
    }
    const closeGeneration = tabCloseGenerationRef.current
    const removeReleaseListener = onTabStripPointerGestureRelease(() => {
      removeReleaseListener()
      scheduleFrame(() => {
        updateTabStripOverflowState()
        if (isFocused && closeGeneration === tabCloseGenerationRef.current) {
          revealFocusedSlot()
        }
      })
    })
    return () => {
      removeReleaseListener()
      cancel()
    }
  }, [
    activeDockSlotId,
    activeVisibleTabId,
    isFocused,
    recordScrollAnchor,
    scheduleFrame,
    stickToEndRef,
    tabClosedThisCommitRef,
    tabCloseGenerationRef,
    tabStripRef,
    updateTabStripOverflowState
  ])
}
