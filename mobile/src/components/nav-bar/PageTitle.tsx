import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Animated,
  Platform,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent
} from 'react-native'
import { layout, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
// Title plus one subtitle line before the first layout reports the real height.
const FALLBACK_TITLE_HEIGHT = 62
// Native lists snap the fold themselves; a page only sees scroll events, so this many quiet frames
// mean the scroll has stopped with the title half under the bar.
const WEB_SETTLE_DELAY_MS = 80
const NATIVE_SNAP = Platform.OS !== 'web'

type PageTitleProps = {
  title: string
  /** One line under the title, e.g. a status dot and "Connected". */
  subtitle?: ReactNode
  onLayout?: (event: LayoutChangeEvent) => void
}

// A list's title at the top of its content; it scrolls away and the bar's own title fades in.
export function PageTitle({ title, subtitle, onLayout }: PageTitleProps) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.block} onLayout={onLayout}>
      <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
        {title}
      </Text>
      {subtitle !== undefined ? <View style={styles.subtitleRow}>{subtitle}</View> : null}
    </View>
  )
}

export type CollapsingTitle = ReturnType<typeof useCollapsingTitle>

/**
 * Scroll state shared by a NavBar and the list that holds its PageTitle: the bar title fades in as the
 * page title slides under it, following the finger, and a scroll left half-folded settles like iOS.
 */
export function useCollapsingTitle(
  scrollTo: (offset: number) => void,
  options: {
    /** Each scroll's offset, for a caller that needs the fold as state; keep it stable. */
    onOffset?: (offset: number) => void
    /** A list with pull to refresh settles the fold after the scroll instead: native snap offsets
     *  clamp the rest point to 0, which hides the refresh spinner on iOS. */
    refreshable?: boolean
  } = {}
) {
  const { onOffset } = options
  const nativeSnap = NATIVE_SNAP && options.refreshable !== true
  const scrollY = useRef(new Animated.Value(0)).current
  const offsetRef = useRef(0)
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const touching = useRef(false)
  const [titleHeight, setTitleHeight] = useState(FALLBACK_TITLE_HEIGHT)

  useEffect(
    () => () => {
      if (settleTimer.current) {
        clearTimeout(settleTimer.current)
      }
    },
    []
  )

  // Settles only once the finger is up and the scroll has stopped, so it never fights a held drag.
  const scheduleSettle = useCallback(() => {
    if (nativeSnap) {
      return
    }
    if (settleTimer.current) {
      clearTimeout(settleTimer.current)
    }
    settleTimer.current = setTimeout(() => {
      const offset = offsetRef.current
      if (!touching.current && offset > 0 && offset < titleHeight) {
        scrollTo(offset < titleHeight / 2 ? 0 : titleHeight)
      }
    }, WEB_SETTLE_DELAY_MS)
  }, [nativeSnap, scrollTo, titleHeight])

  const onScroll = useMemo(
    () =>
      Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
        useNativeDriver: Platform.OS !== 'web',
        // Omit JS listener when native snap handles settling and no onOffset observer is attached.
        ...(nativeSnap && !onOffset
          ? {}
          : {
              listener: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
                offsetRef.current = event.nativeEvent.contentOffset.y
                onOffset?.(offsetRef.current)
                scheduleSettle()
              }
            })
      }),
    [nativeSnap, onOffset, scheduleSettle, scrollY]
  )

  // Touch events reach the list on native and in the page's WebView alike; drag callbacks don't on web.
  // Native snaps at release like an iOS large title: half-folded titles land open or folded, and
  // anything past the title scrolls freely.
  const touchHandlers = useMemo(
    () => ({
      ...(nativeSnap ? { snapToOffsets: [0, titleHeight], snapToEnd: false } : null),
      onTouchStart: () => {
        touching.current = true
      },
      onTouchEnd: () => {
        touching.current = false
        scheduleSettle()
      },
      onTouchCancel: () => {
        touching.current = false
        scheduleSettle()
      }
    }),
    [nativeSnap, scheduleSettle, titleHeight]
  )

  const onTitleLayout = useCallback((event: LayoutChangeEvent) => {
    const height = Math.round(event.nativeEvent.layout.height)
    if (height > 0) {
      setTitleHeight(height)
    }
  }, [])

  // Drives the same collapse state from a Reanimated ScrollView handler.
  const syncScrollOffset = useCallback(
    (offset: number) => {
      scrollY.setValue(offset)
      offsetRef.current = offset
      onOffset?.(offset)
      scheduleSettle()
    },
    [onOffset, scheduleSettle, scrollY]
  )

  // The list went away (no rows), so nothing is scrolled under the bar any more.
  const reset = useCallback(() => {
    offsetRef.current = 0
    scrollY.setValue(0)
  }, [scrollY])

  const barTitleOpacity = useMemo(
    () =>
      scrollY.interpolate({
        inputRange: [titleHeight * 0.35, titleHeight * 0.7],
        outputRange: [0, 1],
        extrapolate: 'clamp'
      }),
    [scrollY, titleHeight]
  )
  const barDividerOpacity = useMemo(
    () =>
      scrollY.interpolate({
        inputRange: [titleHeight * 0.7, titleHeight],
        outputRange: [0, 1],
        extrapolate: 'clamp'
      }),
    [scrollY, titleHeight]
  )

  return {
    onScroll,
    syncScrollOffset,
    touchHandlers,
    onTitleLayout,
    reset,
    barTitleOpacity,
    barDividerOpacity
  }
}

const stylesSheet = themedStyleSheet((colors) => ({
  block: {
    paddingHorizontal: layout.screenInset,
    paddingTop: spacing.xs,
    paddingBottom: spacing.md,
    gap: 3
  },
  // Home's "Welcome back" size: room for the name, well short of iOS's 34 pt large title.
  title: {
    ...type.pageTitle,
    color: colors.textPrimary
  },
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minWidth: 0
  }
}))
