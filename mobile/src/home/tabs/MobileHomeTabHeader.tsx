import { useContext, type ReactNode } from 'react'
import { Animated, StyleSheet, Text, View } from 'react-native'
import { scrollListToTop } from '../../components/list/scroll-to-top'
import { NAV_BAR_HEIGHT, useNavBarScrollDivider } from '../../components/nav-bar/NavBar'
import {
  NavBarButtonGroup,
  NavBarButtonOnSheetContext
} from '../../components/nav-bar/NavBarButton'
import { FoldListButton } from '../../components/nav-bar/FoldListButton'
import { ScrollEdge } from '../../components/nav-bar/ScrollEdge'
import { GLASS_ON } from '../../components/glass/glass-surface'
import { useSecondTabTap } from '../../components/nav-bar/second-tab-tap'
import { NavRailGround, NavRailSlot, useNavRail } from '../../layout/nav-rail'
import { ListFoldContext } from '../../layout/list-fold'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { layout, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileHomeTabComputerLine, type HomeTabComputer } from './MobileHomeTabComputer'

export type MobileHomeTabTitleState = ReturnType<typeof useMobileHomeTabTitle>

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
  /** The one button that starts something new, after the trailing ones. */
  create?: ReactNode
  /** Words beside the title, cut short before it. */
  note?: ReactNode
  computer?: HomeTabComputer | null
}) {
  const styles = useThemedStyles(stylesSheet)
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const colors = useMobileColors()
  const inRail = useNavRail()
  const fold = useContext(ListFoldContext)
  const inColumn = isWideLayout && props.title !== undefined
  return (
    <NavBarButtonOnSheetContext value>
      <View style={[styles.chrome, props.title === undefined && styles.chromeOverPicture]}>
        {inRail ? (
          <>
            <NavRailGround color={colors.groupedPage} />
            {props.trailing ? <NavRailSlot slot="tools">{props.trailing}</NavRailSlot> : null}
            {props.create ? (
              <NavRailSlot slot="main">
                <NavBarButtonGroup rail main>
                  {props.create}
                </NavBarButtonGroup>
              </NavRailSlot>
            ) : null}
          </>
        ) : null}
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
            {(props.trailing || props.create || fold) && !inRail ? (
              <View style={styles.trailing}>
                <NavBarButtonGroup>
                  {props.trailing}
                  {props.create}
                  {fold ? <FoldListButton fold={fold} /> : null}
                </NavBarButtonGroup>
              </View>
            ) : null}
          </View>
          {props.computer ? (
            <View style={styles.subtitleRow}>
              <MobileHomeTabComputerLine computer={props.computer} />
            </View>
          ) : null}
        </View>
        <Animated.View
          pointerEvents="none"
          style={[styles.divider, { opacity: GLASS_ON ? 0 : props.tabTitle.dividerOpacity }]}
        />
        <ScrollEdge ground={colors.groupedPage} />
      </View>
    </NavBarButtonOnSheetContext>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  chrome: {
    zIndex: 1,
    backgroundColor: colors.groupedPage,
    paddingTop: spacing.xs,
    paddingBottom: spacing.xsm
  },
  chromeOverPicture: { backgroundColor: 'transparent' },
  column: { width: '100%', alignSelf: 'center', paddingHorizontal: layout.screenInset },
  row: {
    // Taller only for a title at the largest text sizes.
    minHeight: NAV_BAR_HEIGHT,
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
  titleBesideNote: { flexShrink: 0, flexBasis: 'auto', maxWidth: '70%' },
  note: { flexShrink: 1, minWidth: 0 },
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexShrink: 0,
    marginLeft: 'auto'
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
