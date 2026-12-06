// The Items page's bar: Back (Close, docked), the bot's name and "agent · computer", the Needs you only
// toggle (on Items) and the gear for settings, then the tabs with Items' Needs you count.
import { ChevronLeft, ListFilter, Settings, X } from 'lucide-react-native'
import { MobileSegmentedControl } from '../components/controls/MobileSegmentedControl'
import { NavBar } from '../components/nav-bar/NavBar'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerSelection } from '../platform/haptics/haptics'
import { IconButton } from '../ui/components/IconButton'
import { useUiColors } from '../ui/theme/use-ui-colors'
import { MobileBotNeedsYouCount } from './MobileBotRowBadges'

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
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const { needsYou } = props
  const segments = [
    {
      value: 'items' as const,
      label: t('bots.items.tab', 'Items'),
      ...(needsYou > 0
        ? {
            accessibilityLabel: t('bots.panel.itemsNeedYou', 'Items, {{count}} need you', {
              count: needsYou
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
          <IconButton
            icon={X}
            accessibilityLabel={t('components.sheetHeader.close', 'Close')}
            onPress={props.onBack}
          />
        ) : (
          <IconButton
            icon={ChevronLeft}
            accessibilityLabel={t('common.back', 'Back')}
            onPress={props.onBack}
          />
        )
      }
      grouped
      style={{ backgroundColor: colors.popover }}
      title={props.name}
      subtitle={props.sub}
      trailing={
        <>
          {props.tab === 'items' ? (
            <IconButton
              icon={ListFilter}
              accessibilityLabel={t('bots.items.filter.needsYou', 'Needs you only')}
              selected={props.needsYouOnly}
              onPress={() => {
                triggerSelection()
                props.onNeedsYouOnly()
              }}
            />
          ) : null}
          <IconButton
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
          style={SEGMENTED_MARGIN}
          testIDPrefix="bot-panel-tab-"
        />
      }
    />
  )
}
// The old control takes only a style: Paper's 16 margin and 8 above and below.
const SEGMENTED_MARGIN = { marginHorizontal: 16, marginVertical: 8 }
