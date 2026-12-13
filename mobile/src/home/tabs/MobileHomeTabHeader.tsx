import { useCallback, useMemo, useRef, type ReactNode } from 'react'
import { Animated, Platform, StyleSheet, Text, View } from 'react-native'
import { NAV_BAR_HEIGHT } from '../../components/nav-bar/NavBar'
import {
  NAV_BAR_BUTTON_SIZE,
  NAV_BAR_ICON_SIZE,
  NavBarButtonOnSheetContext
} from '../../components/nav-bar/NavBarButton'
import { layout, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileHomeTabComputerLine, type HomeTabComputer } from './MobileHomeTabComputer'

export type MobileHomeTabTitleState = ReturnType<typeof useMobileHomeTabTitle>

// Scroll distance over which the bottom hairline fades in once the list leaves the top.
const HAIRLINE_FADE_PX = 12
// Aligns a trailing NavBarButton's icon edge to the page margin, matching NavBar.
const TRAILING_EDGE_OFFSET = -(NAV_BAR_BUTTON_SIZE - NAV_BAR_ICON_SIZE) / 2

/** Scroll-only hairline state shared by a Home tab's header and its scrollable list. */
export function useMobileHomeTabTitle() {
  const scrollY = useRef(new Animated.Value(0)).current
  const onScroll = useMemo(
    () =>
      Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
        useNativeDriver: Platform.OS !== 'web'
      }),
    [scrollY]
  )
  const dividerOpacity = useMemo(
    () =>
      scrollY.interpolate({
        inputRange: [0, HAIRLINE_FADE_PX],
        outputRange: [0, 1],
        extrapolate: 'clamp'
      }),
    [scrollY]
  )
  const ref = useCallback(
    (node: unknown) => {
      if (!node) {
        scrollY.setValue(0)
      }
    },
    [scrollY]
  )
  return useMemo(
    () => ({
      dividerOpacity,
      scrollProps: {
        ref,
        onScroll,
        scrollEventThrottle: 16
      }
    }),
    [dividerOpacity, onScroll, ref]
  )
}

/** Single-row Home tab header: left-aligned 22pt title vertically centered with trailing actions. */
export function MobileHomeTabHeader(props: {
  title: string
  tabTitle: MobileHomeTabTitleState
  /** At most two NavBarButtons. */
  trailing?: ReactNode
  computer?: HomeTabComputer | null
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <NavBarButtonOnSheetContext value={true}>
      <View style={styles.chrome}>
        <View style={styles.row}>
          <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
            {props.title}
          </Text>
          {props.trailing ? <View style={styles.trailing}>{props.trailing}</View> : null}
        </View>
        {props.computer ? (
          <View style={styles.subtitleRow}>
            <MobileHomeTabComputerLine computer={props.computer} />
          </View>
        ) : null}
        <Animated.View
          pointerEvents="none"
          style={[styles.divider, { opacity: props.tabTitle.dividerOpacity }]}
        />
      </View>
    </NavBarButtonOnSheetContext>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  chrome: {
    backgroundColor: colors.groupedPage,
    paddingTop: spacing.xs,
    paddingHorizontal: layout.screenInset,
    paddingBottom: spacing.xsm
  },
  row: {
    height: NAV_BAR_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm
  },
  title: {
    ...type.homeTabTitle,
    color: colors.textPrimary,
    flex: 1,
    minWidth: 0
  },
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexShrink: 0,
    marginRight: TRAILING_EDGE_OFFSET
  },
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minWidth: 0,
    marginTop: -spacing.xs,
    paddingBottom: spacing.xxs
  },
  divider: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle
  }
}))
