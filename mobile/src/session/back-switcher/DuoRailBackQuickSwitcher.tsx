import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { useOpenBotHome } from '../../bots/use-open-bot-home'
import type { DuoRailControlFrame } from '../../layout/duo-status-row'
import type { SideRailStrip } from '../../layout/side-rail-strip'
import { triggerEdgeBump } from '../../platform/haptics/haptics'
import { useOpenMobileSession } from '../use-open-mobile-session'
import { BACK_SWITCHER_LONG_PRESS_MS } from './back-switcher-geometry'
import { useBackSwitcherHoldDelayMs } from './back-switcher-hold-delay-preference'
import {
  DuoRailBackQuickSwitcherPopover,
  type PopoverBridge
} from './DuoRailBackQuickSwitcherPopover'

const TAP_SUPPRESS_WINDOW_MS = 350
const TAP_DEDUP_WINDOW_MS = 250
// Keep distance-based Pan activation unreachable so only activateAfterLongPress opens the popover.
const LONG_PRESS_ONLY_MIN_DISTANCE = 10_000
const HOLD_WOBBLE_SLOP_PX = 10
const HOLD_TIMER_TOLERANCE_MS = 25

const NOOP = () => {}

type DuoRailBackQuickSwitcherProps = {
  frame: DuoRailControlFrame
  strip: SideRailStrip
  windowWidth: number
  windowHeight: number
  insets: { top: number; right: number; bottom: number; left: number }
  onBack: () => void
  children: (props: { onPress: () => void; onLongPress: () => void }) => ReactNode
}

export function DuoRailBackQuickSwitcher({
  frame,
  strip,
  windowWidth,
  windowHeight,
  insets,
  onBack,
  children
}: DuoRailBackQuickSwitcherProps) {
  const holdDelayMs = useBackSwitcherHoldDelayMs()
  const enabled = holdDelayMs > 0
  // Keep navigation hooks mounted here rather than inside the popover so closing the popover never cancels cross-host transitions.
  const openBotHome = useOpenBotHome()
  const openMobileSession = useOpenMobileSession()
  const [open, setOpen] = useState(false)
  const activeRef = useRef(false)
  const suppressTapRef = useRef(false)
  const lastClosedAtRef = useRef(0)
  const lastTapAtRef = useRef(0)
  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  const bridgeRef = useRef<PopoverBridge | null>(null)
  const touchDownAtRef = useRef(0)
  const touchOriginRef = useRef<{ x: number; y: number } | null>(null)
  const deferredPointerRef = useRef<{ x: number; y: number } | null>(null)
  const deferredOpenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearDeferredOpen = useCallback(() => {
    if (deferredOpenTimerRef.current !== null) {
      clearTimeout(deferredOpenTimerRef.current)
      deferredOpenTimerRef.current = null
    }
    deferredPointerRef.current = null
  }, [])

  useEffect(() => clearDeferredOpen, [clearDeferredOpen])

  useEffect(() => {
    if (!enabled) {
      clearDeferredOpen()
      touchDownAtRef.current = 0
      touchOriginRef.current = null
      if (open) {
        activeRef.current = false
        pointerRef.current = null
        setOpen(false)
      }
    }
  }, [clearDeferredOpen, enabled, open])

  const handleTapBack = useCallback(() => {
    const now = Date.now()
    if (
      activeRef.current ||
      suppressTapRef.current ||
      now - lastClosedAtRef.current < TAP_SUPPRESS_WINDOW_MS ||
      now - lastTapAtRef.current < TAP_DEDUP_WINDOW_MS
    ) {
      suppressTapRef.current = false
      return
    }
    lastTapAtRef.current = now
    onBack()
  }, [onBack])

  const openPopoverAt = useCallback((x: number, y: number) => {
    activeRef.current = true
    suppressTapRef.current = true
    pointerRef.current = { x, y }
    setOpen(true)
    triggerEdgeBump()
  }, [])

  const handleGestureBegin = useCallback(
    (x: number, y: number) => {
      clearDeferredOpen()
      touchDownAtRef.current = Date.now()
      touchOriginRef.current = { x, y }
    },
    [clearDeferredOpen]
  )

  const handleGestureStart = useCallback(
    (x: number, y: number) => {
      if (!enabled) {
        return
      }
      clearDeferredOpen()
      const downAt = touchDownAtRef.current
      const elapsed = downAt > 0 ? Date.now() - downAt : holdDelayMs
      if (elapsed < holdDelayMs - HOLD_TIMER_TOLERANCE_MS) {
        deferredPointerRef.current = { x, y }
        deferredOpenTimerRef.current = setTimeout(() => {
          deferredOpenTimerRef.current = null
          const latestPoint = deferredPointerRef.current ?? { x, y }
          deferredPointerRef.current = null
          openPopoverAt(latestPoint.x, latestPoint.y)
        }, holdDelayMs - elapsed)
        return
      }
      openPopoverAt(x, y)
    },
    [clearDeferredOpen, enabled, holdDelayMs, openPopoverAt]
  )

  const handleGestureUpdate = useCallback(
    (x: number, y: number) => {
      if (deferredOpenTimerRef.current !== null) {
        deferredPointerRef.current = { x, y }
        const origin = touchOriginRef.current
        if (origin) {
          const dx = x - origin.x
          const dy = y - origin.y
          if (dx * dx + dy * dy > HOLD_WOBBLE_SLOP_PX * HOLD_WOBBLE_SLOP_PX) {
            clearDeferredOpen()
          }
        }
        return
      }
      if (!activeRef.current) {
        return
      }
      pointerRef.current = { x, y }
      bridgeRef.current?.updatePointer(x, y)
    },
    [clearDeferredOpen]
  )

  const handleGestureFinalize = useCallback(
    (success: boolean) => {
      clearDeferredOpen()
      touchDownAtRef.current = 0
      touchOriginRef.current = null
      if (!activeRef.current) {
        return
      }
      activeRef.current = false
      lastClosedAtRef.current = Date.now()
      if (success) {
        bridgeRef.current?.commitSelection()
      }
      pointerRef.current = null
      setOpen(false)
      setTimeout(() => {
        suppressTapRef.current = false
      }, 0)
    },
    [clearDeferredOpen]
  )

  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .enabled(enabled)
      .activateAfterLongPress(enabled ? holdDelayMs : BACK_SWITCHER_LONG_PRESS_MS)
      .minDistance(LONG_PRESS_ONLY_MIN_DISTANCE)
      .shouldCancelWhenOutside(false)
      .runOnJS(true)
      .onBegin((event) => {
        handleGestureBegin(event.absoluteX, event.absoluteY)
      })
      .onStart((event) => {
        handleGestureStart(event.absoluteX, event.absoluteY)
      })
      .onUpdate((event) => {
        handleGestureUpdate(event.absoluteX, event.absoluteY)
      })
      .onFinalize((_event, success) => {
        handleGestureFinalize(success)
      })
    const tap = Gesture.Tap()
      .enabled(enabled)
      .maxDuration(Math.max(100, (enabled ? holdDelayMs : BACK_SWITCHER_LONG_PRESS_MS) - 1))
      .shouldCancelWhenOutside(true)
      .runOnJS(true)
      .onEnd((_event, success) => {
        if (success) {
          handleTapBack()
        }
      })
    return Gesture.Exclusive(pan, tap)
  }, [
    enabled,
    holdDelayMs,
    handleGestureBegin,
    handleGestureStart,
    handleGestureUpdate,
    handleGestureFinalize,
    handleTapBack
  ])

  const buttonContent = children({ onPress: handleTapBack, onLongPress: NOOP })

  return (
    <>
      {open ? (
        <DuoRailBackQuickSwitcherPopover
          frame={frame}
          strip={strip}
          windowWidth={windowWidth}
          windowHeight={windowHeight}
          insets={insets}
          pointerRef={pointerRef}
          bridgeRef={bridgeRef}
          openBotHome={openBotHome}
          openMobileSession={openMobileSession}
        />
      ) : null}
      <View
        pointerEvents="box-none"
        style={{
          position: 'absolute',
          top: frame.top,
          left: frame.left,
          width: frame.size,
          height: frame.size,
          ...(open ? { zIndex: 1002 } : {})
        }}
      >
        {enabled ? (
          <GestureDetector gesture={gesture} touchAction="none">
            <View
              style={{
                width: frame.size,
                height: frame.size,
                ...(typeof document !== 'undefined' ? WEB_NO_SELECT : {})
              }}
            >
              {buttonContent}
            </View>
          </GestureDetector>
        ) : (
          buttonContent
        )}
      </View>
    </>
  )
}

const WEB_NO_SELECT = {
  userSelect: 'none',
  WebkitUserSelect: 'none',
  WebkitTouchCallout: 'none'
} as const as object
