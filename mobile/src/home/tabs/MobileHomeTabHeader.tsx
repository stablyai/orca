import { Settings } from 'lucide-react-native'
import type { ReactNode } from 'react'
import { Animated, StyleSheet, Text, View } from 'react-native'
import { NAV_BAR_HEIGHT, useNavBarScrollDivider } from '../../components/nav-bar/NavBar'
import {
  NAV_BAR_BUTTON_SIZE,
  NAV_BAR_ICON_SIZE,
  NavBarButton,
  NavBarButtonOnSheetContext
} from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { layout, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileHomeTabComputerLine, type HomeTabComputer } from './MobileHomeTabComputer'

export type MobileHomeTabTitleState = ReturnType<typeof useMobileHomeTabTitle>

// Aligns a trailing NavBarButton's icon edge to the page margin, matching NavBar.
const EDGE_OFFSET = -(NAV_BAR_BUTTON_SIZE - NAV_BAR_ICON_SIZE) / 2

/** Scroll-only hairline state shared by a Home tab's header and its scrollable list. */
export function useMobileHomeTabTitle() {
  return useNavBarScrollDivider()
}

/** Settings, on each of the tabs that lead the bar. */
export function HomeSettingsButton() {
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  return (
    <NavBarButton
      icon={Settings}
      accessibilityLabel={t('common.settings', 'Settings')}
      onPress={() => router.push('/settings')}
    />
  )
}

/** Single-row Home tab header: left-aligned 22pt title vertically centered with trailing actions. */
export function MobileHomeTabHeader(props: {
  /** None on the first screen, which has only the button. */
  title?: string
  tabTitle: MobileHomeTabTitleState
  /** At most three NavBarButtons: the page's own, its filter, then Settings, so the last two never move. */
  trailing?: ReactNode
  computer?: HomeTabComputer | null
  /** Under the title: tabs that switch the page. */
  accessory?: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <NavBarButtonOnSheetContext value>
      <View style={styles.chrome}>
        <View style={styles.row}>
          {props.title === undefined ? null : (
            <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
              {props.title}
            </Text>
          )}
          {props.trailing ? <View style={styles.trailing}>{props.trailing}</View> : null}
        </View>
        {props.computer ? (
          <View style={styles.subtitleRow}>
            <MobileHomeTabComputerLine computer={props.computer} />
          </View>
        ) : null}
        {props.accessory ? <View style={styles.accessory}>{props.accessory}</View> : null}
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
    marginLeft: 'auto',
    marginRight: EDGE_OFFSET
  },
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minWidth: 0,
    marginTop: -spacing.xs,
    paddingBottom: spacing.xxs
  },
  accessory: { paddingBottom: spacing.xs },
  divider: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle
  }
}))
