import type { ReactNode } from 'react'
import { Animated, StyleSheet, Text, View } from 'react-native'
import { scrollListToTop } from '../../components/list/scroll-to-top'
import { NAV_BAR_HEIGHT, useNavBarScrollDivider } from '../../components/nav-bar/NavBar'
import {
  NAV_BAR_BUTTON_SIZE,
  NAV_BAR_ICON_SIZE,
  NavBarButtonOnSheetContext
} from '../../components/nav-bar/NavBarButton'
import { useSecondTabTap } from '../../components/nav-bar/second-tab-tap'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { layout, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileHomeTabComputerLine, type HomeTabComputer } from './MobileHomeTabComputer'

export type MobileHomeTabTitleState = ReturnType<typeof useMobileHomeTabTitle>

// Aligns a trailing NavBarButton's icon edge to the page margin, matching NavBar.
const TRAILING_EDGE_OFFSET = -(NAV_BAR_BUTTON_SIZE - NAV_BAR_ICON_SIZE) / 2

/** Scroll-only hairline state shared by a Home tab's header and its list, which a second tap on the tab takes to its top. */
export function useMobileHomeTabTitle() {
  const title = useNavBarScrollDivider()
  useSecondTabTap(() => scrollListToTop(title.list.current))
  return title
}

/** Single-row Home tab header: left-aligned 22pt title vertically centered with trailing actions. */
export function MobileHomeTabHeader(props: {
  /** None on the first screen, which has only the button. */
  title?: string
  tabTitle: MobileHomeTabTitleState
  /** At most two NavBarButtons. */
  trailing?: ReactNode
  /** Words beside the title, cut short before it. */
  note?: ReactNode
  computer?: HomeTabComputer | null
}) {
  const styles = useThemedStyles(stylesSheet)
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const inColumn = isWideLayout && props.title !== undefined
  return (
    <NavBarButtonOnSheetContext value>
      <View style={styles.chrome}>
        <View style={[styles.column, inColumn && { maxWidth: contentMaxWidth }]}>
          <View style={styles.row}>
            {props.title === undefined ? null : (
              <Text
                style={[styles.title, props.note ? styles.titleBesideNote : null]}
                numberOfLines={1}
                accessibilityRole="header"
              >
                {props.title}
              </Text>
            )}
            {props.note ? <View style={styles.note}>{props.note}</View> : null}
            {props.trailing ? <View style={styles.trailing}>{props.trailing}</View> : null}
          </View>
          {props.computer ? (
            <View style={styles.subtitleRow}>
              <MobileHomeTabComputerLine computer={props.computer} />
            </View>
          ) : null}
        </View>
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
    paddingBottom: spacing.xsm
  },
  column: { width: '100%', alignSelf: 'center', paddingHorizontal: layout.screenInset },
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
  titleBesideNote: { flexShrink: 0, flexBasis: 'auto', maxWidth: '100%' },
  note: { flexShrink: 1, minWidth: 0 },
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexShrink: 0,
    marginLeft: 'auto',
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
