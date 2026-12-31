import { createContext, useContext } from 'react'
import { Text, View } from 'react-native'
import { NavBarButton, asNavBarButton } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import {
  countMobileSessionDesktopTabs,
  type MobileSessionTabSummary
} from './mobile-session-tab-rows'
import { mobileTabCountLabel } from './mobile-tab-count-label'

const CountContext = createContext<number | null>(0)

// NavBarButton draws an icon; this one is the tab count in a box, in the colour the button gives it.
function TabCountGlyph({ color }: { color?: string }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const count = useContext(CountContext)
  const resolvedColor = color ?? colors.textPrimary
  return (
    <View style={[styles.box, { borderColor: resolvedColor }]}>
      {/* Fixed like the icons beside it: scaled digits outgrow the 22 pt square. */}
      <Text
        allowFontScaling={false}
        numberOfLines={1}
        style={[
          styles.count,
          count !== null && count > 99 && styles.countCompact,
          { color: resolvedColor }
        ]}
      >
        {count !== null && count > 99 ? '99+' : count}
      </Text>
    </View>
  )
}

/** The boxed tab count that opens the sidebar, and tells screen readers how many other tabs need you. */
export function MobileSessionTabsButton({
  tabs,
  loaded,
  activeTabId,
  opening,
  active,
  onPress
}: {
  tabs: readonly MobileSessionTabSummary[]
  /** The tabs have been read; until then the box says no number. */
  loaded: boolean
  activeTabId: string | null
  /** A new tab is on its way, and already counted. */
  opening: boolean
  /** The docked sidebar is showing. */
  active: boolean
  onPress: () => void
}) {
  const t = useMobileTranslation()
  const count = countMobileSessionDesktopTabs(tabs) + (opening ? 1 : 0)
  const needYou = countMobileSessionDesktopTabs(
    tabs.filter((row) => row.tab.id !== activeTabId && row.group === 'needs-you')
  )
  const countLabel = loaded
    ? mobileTabCountLabel(t, count)
    : t('session.presentation.loadingTabs', 'Loading tabs')
  const needYouLabel =
    needYou === 1
      ? t('session.tabBar.needYou_one', '{{count}} needs you', { count: needYou })
      : t('session.tabBar.needYou_other', '{{count}} need you', { count: needYou })
  return (
    <CountContext.Provider value={loaded ? count : null}>
      <NavBarButton
        icon={TabCountGlyph}
        active={active}
        accessibilityLabel={needYou > 0 ? `${countLabel}, ${needYouLabel}` : countLabel}
        onPress={onPress}
      />
    </CountContext.Provider>
  )
}

asNavBarButton(MobileSessionTabsButton)

// Fills NavBarButton's icon grid: a 22 pt square with a 2 pt line.
const stylesSheet = themedStyleSheet(() => ({
  box: {
    minWidth: 22,
    height: 22,
    paddingHorizontal: 3,
    borderRadius: 5,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center'
  },
  count: { fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'] },
  countCompact: { fontSize: 10, letterSpacing: -0.3 }
}))
