import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance
} from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { useOpenBotHome } from '../../bots/use-open-bot-home'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { DuoRailControlFrame } from '../../layout/duo-status-row'
import type { SideRailStrip } from '../../layout/side-rail-strip'
import { triggerEdgeBump, triggerSelection } from '../../platform/haptics/haptics'
import { paletteForScheme } from '../../theme/mobile-theme'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { useOpenMobileSession } from '../use-open-mobile-session'
import {
  BACK_SWITCHER_LONG_PRESS_MS,
  computeEdgeAutoScrollVelocity,
  computePopoverFrame,
  hitTestBackSwitcherRow
} from './back-switcher-geometry'
import type { BackSwitcherItem } from './back-switcher-sections'
import { BackSwitcherPopoverCard } from './DuoRailBackQuickSwitcherCard'
import { useBackSwitcherHoldDelayMs } from './back-switcher-hold-delay-preference'
import { useBackSwitcherData } from './use-back-switcher-data'

const TAP_SUPPRESS_WINDOW_MS = 350
const TAP_DEDUP_WINDOW_MS = 250

type PopoverBridge = {
  updatePointer: (x: number, y: number) => void
  commitSelection: () => void
}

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
  const [open, setOpen] = useState(false)
  const activeRef = useRef(false)
  const suppressTapRef = useRef(false)
  const lastClosedAtRef = useRef(0)
  const lastTapAtRef = useRef(0)
  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  const bridgeRef = useRef<PopoverBridge | null>(null)

  useEffect(() => {
    if (!enabled && open) {
      activeRef.current = false
      pointerRef.current = null
      setOpen(false)
    }
  }, [enabled, open])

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

  const handleGestureStart = useCallback(
    (x: number, y: number) => {
      if (!enabled) {
        return
      }
      activeRef.current = true
      suppressTapRef.current = true
      pointerRef.current = { x, y }
      setOpen(true)
      triggerEdgeBump()
    },
    [enabled]
  )

  const handleGestureUpdate = useCallback((x: number, y: number) => {
    if (!activeRef.current) {
      return
    }
    pointerRef.current = { x, y }
    bridgeRef.current?.updatePointer(x, y)
  }, [])

  const handleGestureFinalize = useCallback((success: boolean) => {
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
  }, [])

  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .enabled(enabled)
      .activateAfterLongPress(enabled ? holdDelayMs : BACK_SWITCHER_LONG_PRESS_MS)
      .minDistance(0)
      .shouldCancelWhenOutside(false)
      .runOnJS(true)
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

type DuoRailBackQuickSwitcherPopoverProps = Omit<
  DuoRailBackQuickSwitcherProps,
  'onBack' | 'children'
> & {
  pointerRef: { current: { x: number; y: number } | null }
  bridgeRef: { current: PopoverBridge | null }
}

function DuoRailBackQuickSwitcherPopover({
  frame,
  strip,
  windowWidth,
  windowHeight,
  insets,
  pointerRef,
  bridgeRef
}: DuoRailBackQuickSwitcherPopoverProps) {
  const t = useMobileTranslation()
  const scheme = useMobileColorScheme()
  const colors = paletteForScheme(scheme)
  const openBotHome = useOpenBotHome()
  const openMobileSession = useOpenMobileSession()
  const { currentWorktreeId, currentExecutionHost, sections, layout, loading } =
    useBackSwitcherData()

  const popoverFrame = useMemo(
    () =>
      computePopoverFrame({
        backFrame: frame,
        strip,
        windowWidth,
        windowHeight,
        insets,
        contentHeight: layout.contentHeight
      }),
    [frame, strip, windowWidth, windowHeight, insets, layout.contentHeight]
  )

  const maxScrollOffset = Math.max(0, layout.contentHeight - popoverFrame.height)
  const scrollViewRef = useRef<ScrollViewInstance>(null)
  const scrollOffsetRef = useRef(0)
  const [highlightedId, setHighlightedId] = useState<string | null>(null)
  const highlightedItemRef = useRef<BackSwitcherItem | null>(null)

  const latest = {
    popoverFrame,
    entries: layout.entries,
    maxScrollOffset,
    currentWorktreeId,
    currentExecutionHost,
    openBotHome,
    openMobileSession
  }
  const latestRef = useRef(latest)
  latestRef.current = latest

  const syncHitTest = useCallback((x: number, y: number) => {
    const { popoverFrame: currentFrame, entries } = latestRef.current
    const hit = hitTestBackSwitcherRow({
      pointerX: x,
      pointerY: y,
      popoverFrame: currentFrame,
      scrollOffset: scrollOffsetRef.current,
      entries
    })
    const prevId = highlightedItemRef.current?.id ?? null
    const nextId = hit?.id ?? null
    highlightedItemRef.current = hit
    if (prevId !== nextId) {
      setHighlightedId(nextId)
      if (hit !== null) {
        triggerSelection()
      }
    }
  }, [])

  const commitSelection = useCallback(() => {
    const selected = highlightedItemRef.current
    if (!selected) {
      return
    }
    const {
      currentWorktreeId: activeWorktreeId,
      currentExecutionHost: activeExec,
      openBotHome: openBot,
      openMobileSession: openSession
    } = latestRef.current
    if (selected.kind === 'bot') {
      openBot(selected.place, selected.bot)
      return
    }
    const selectedExec = selected.executionHost ?? LOCAL_EXECUTION_HOST_ID
    const currentExec = activeExec ?? LOCAL_EXECUTION_HOST_ID
    if (
      selected.worktreeId === activeWorktreeId &&
      selectedExec === currentExec &&
      !selected.paneKey
    ) {
      return
    }
    openSession({
      hostId: selected.hostId,
      worktreeId: selected.worktreeId,
      name: selected.title,
      ...(selected.paneKey ? { paneKey: selected.paneKey } : {}),
      ...(selected.executionHost ? { executionHost: selected.executionHost } : {})
    })
  }, [])

  useEffect(() => {
    bridgeRef.current = { updatePointer: syncHitTest, commitSelection }
    if (pointerRef.current) {
      syncHitTest(pointerRef.current.x, pointerRef.current.y)
    }
    return () => {
      bridgeRef.current = null
    }
  }, [bridgeRef, pointerRef, syncHitTest, commitSelection])

  // Re-evaluate hit-test whenever sections/layout update while holding.
  useEffect(() => {
    if (pointerRef.current) {
      syncHitTest(pointerRef.current.x, pointerRef.current.y)
    }
  }, [layout, popoverFrame, pointerRef, syncHitTest])

  // Smooth rAF edge auto-scroll while dragging near the top or bottom edge of an overflowing popover.
  useEffect(() => {
    if (typeof requestAnimationFrame !== 'function') {
      return
    }
    let rafId: number | null = null
    let lastTime = 0
    const step = (now: number) => {
      const pointer = pointerRef.current
      if (pointer) {
        const { popoverFrame: currentFrame, maxScrollOffset: maxScroll } = latestRef.current
        const velocity = computeEdgeAutoScrollVelocity({
          pointerX: pointer.x,
          pointerY: pointer.y,
          popoverFrame: currentFrame,
          scrollOffset: scrollOffsetRef.current,
          maxScrollOffset: maxScroll
        })
        if (velocity !== 0 && lastTime > 0) {
          const dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000))
          const nextOffset = Math.min(
            maxScroll,
            Math.max(0, scrollOffsetRef.current + velocity * dt)
          )
          if (Math.abs(nextOffset - scrollOffsetRef.current) > 0.1) {
            scrollOffsetRef.current = nextOffset
            scrollViewRef.current?.scrollTo({ y: nextOffset, animated: false })
            syncHitTest(pointer.x, pointer.y)
          }
        }
      }
      lastTime = now
      rafId = requestAnimationFrame(step)
    }
    rafId = requestAnimationFrame(step)
    return () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
      }
    }
  }, [pointerRef, syncHitTest])

  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollOffsetRef.current = event.nativeEvent.contentOffset.y
  }, [])

  const emptyLabel = loading
    ? t('session.backSwitcher.loading', 'Loading chats…')
    : t('session.backSwitcher.empty', 'No bots or active threads')

  return (
    <View
      pointerEvents="none"
      style={[
        styles.backdrop,
        {
          width: windowWidth,
          height: windowHeight,
          backgroundColor: scheme === 'dark' ? 'rgba(0, 0, 0, 0.18)' : 'rgba(0, 0, 0, 0.08)'
        }
      ]}
      accessibilityRole="menu"
      accessibilityLabel={t('session.backSwitcher.label', 'Quick switch chat')}
    >
      <BackSwitcherPopoverCard
        popoverFrame={popoverFrame}
        isDark={scheme === 'dark'}
        colors={colors}
        scrollViewRef={scrollViewRef}
        onScroll={handleScroll}
        sections={sections}
        highlightedId={highlightedId}
        emptyLabel={emptyLabel}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  backdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    zIndex: 1000
  }
})
