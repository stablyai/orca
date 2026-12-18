import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance
} from 'react-native'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { HostBot } from '../../bots/host-bots-read'
import type { BotHomePlace } from '../../bots/use-open-bot-home'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { DuoRailControlFrame } from '../../layout/duo-status-row'
import type { SideRailStrip } from '../../layout/side-rail-strip'
import { triggerSelection } from '../../platform/haptics/haptics'
import { paletteForScheme } from '../../theme/mobile-theme'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import type { MobileSessionRouteParams } from '../mobile-session-route'
import {
  computeEdgeAutoScrollVelocity,
  computePopoverFrame,
  hitTestBackSwitcherRow
} from './back-switcher-geometry'
import type { BackSwitcherItem } from './back-switcher-sections'
import { BackSwitcherPopoverCard } from './DuoRailBackQuickSwitcherCard'
import { useBackSwitcherData } from './use-back-switcher-data'

export type PopoverBridge = {
  updatePointer: (x: number, y: number) => void
  commitSelection: () => void
}

export type DuoRailBackQuickSwitcherPopoverProps = {
  frame: DuoRailControlFrame
  strip: SideRailStrip
  windowWidth: number
  windowHeight: number
  insets: { top: number; right: number; bottom: number; left: number }
  pointerRef: { current: { x: number; y: number } | null }
  bridgeRef: { current: PopoverBridge | null }
  openBotHome: (place: BotHomePlace, bot: HostBot) => void
  openMobileSession: (params: MobileSessionRouteParams) => void
}

export function DuoRailBackQuickSwitcherPopover({
  frame,
  strip,
  windowWidth,
  windowHeight,
  insets,
  pointerRef,
  bridgeRef,
  openBotHome,
  openMobileSession
}: DuoRailBackQuickSwitcherPopoverProps) {
  const t = useMobileTranslation()
  const scheme = useMobileColorScheme()
  const colors = paletteForScheme(scheme)
  const { hostId, currentWorktreeId, currentExecutionHost, sections, layout, loading } =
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
    hostId,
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
      hostId: activeHostId,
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
      selected.hostId === activeHostId &&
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
