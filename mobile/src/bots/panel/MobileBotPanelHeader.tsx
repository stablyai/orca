// The Items page's bar: Back (Close, docked), the bot's name and "agent · computer", the Needs you only
// toggle (on Items) and the gear for settings, then the tabs with Items' Needs you count.
import type { Animated } from 'react-native'
import { ChevronLeft, ListFilter, Settings, X } from 'lucide-react-native'
import { MobileSegmentedControl } from '../../components/controls/MobileSegmentedControl'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerSelection } from '../../platform/haptics/haptics'
import { layout, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileBotNeedsYouCount } from '../MobileBotRowBadges'

export type PanelTab = 'items' | 'chats' | 'files'

export function MobileBotPanelHeader(props: {
  name: string
  sub: string
  docked: boolean
  onBack: () => void
  tab: PanelTab
  onTab: (tab: PanelTab) => void
  needsYou: number
  /** Items show only what needs you. */
  needsYouOnly: boolean
  onNeedsYouOnly: () => void
  onSettings: () => void
  dividerOpacity?: Animated.AnimatedInterpolation<number>
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { needsYou } = props
  const segments = [
    {
      value: 'items' as const,
      label: t('bots.items.tab', 'Items'),
      ...(needsYou > 0
        ? {
            accessibilityLabel: t('bots.panel.itemsNeedYou', 'Items, {{count}} need you', {
              count: needsYou,
              defaultValue_one: 'Items, {{count}} needs you'
            }),
            trailing: <MobileBotNeedsYouCount count={needsYou} />
          }
        : {})
    },
    { value: 'chats' as const, label: t('bots.panel.chats', 'Chats') },
    { value: 'files' as const, label: t('bots.panel.files', 'Files') }
  ]
  return (
    <NavBar
      leading={
        props.docked ? (
          <NavBarButton
            icon={X}
            accessibilityLabel={t('components.sheetHeader.close', 'Close')}
            onPress={props.onBack}
          />
        ) : (
          <NavBarButton
            icon={ChevronLeft}
            accessibilityLabel={t('common.back', 'Back')}
            onPress={props.onBack}
          />
        )
      }
      grouped
      dividerOpacity={props.dividerOpacity}
      style={styles.bar}
      title={props.name}
      subtitle={props.sub}
      trailing={
        <>
          {props.tab === 'items' ? (
            <NavBarButton
              icon={ListFilter}
              accessibilityLabel={t('bots.items.filter.needsYou', 'Needs you only')}
              active={props.needsYouOnly}
              onPress={() => {
                triggerSelection()
                props.onNeedsYouOnly()
              }}
            />
          ) : null}
          <NavBarButton
            icon={Settings}
            accessibilityLabel={t('bots.sheet.settings', 'Settings')}
            onPress={props.onSettings}
          />
        </>
      }
      accessory={
        <MobileSegmentedControl
          segments={segments}
          selected={props.tab}
          onSelect={props.onTab}
          scrollWhenCrowded
          onSheet
          tabs
          style={styles.segmented}
          testIDPrefix="bot-panel-tab-"
        />
      }
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  bar: { backgroundColor: colors.panelPage },
  // NavBar's accessory slot already pads bottom by spacing.sm.
  segmented: { marginHorizontal: layout.groupInset, marginTop: spacing.sm }
}))
