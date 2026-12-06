import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { TabBar, type TabBarItem } from '../../ui/components/TabBar'
import { HOME_TAB_ICONS } from './home-tab-icons'
import type { HomeTabId } from './home-tabs'

// Why 16: some Android tablets report a gesture inset smaller than the visible pill (#41969).
const MIN_BOTTOM_INSET = 16

export function MobileHomeTabBar(props: {
  tabs: readonly HomeTabId[]
  active: HomeTabId
  bottomInset: number
  /** Agents that need you; a dot on Agents. */
  agentsBadge: number
  /** Bots' Needs you items; a dot on Bots. */
  botsBadge: number
  onSelect: (tab: HomeTabId) => void
}) {
  const t = useMobileTranslation()
  const labels: Record<HomeTabId, string> = {
    feed: t('home.tabs.feed', 'Feed'),
    bots: t('home.tabs.bots', 'Bots'),
    agents: t('home.tabs.agents', 'Agents'),
    usage: t('home.tabs.usage', 'Usage'),
    automations: t('home.tabs.automations', 'Automations')
  }
  const badges: Partial<Record<HomeTabId, number>> = {
    agents: props.agentsBadge,
    bots: props.botsBadge
  }
  const items = props.tabs.map((tab): TabBarItem<HomeTabId> => {
    const count = badges[tab] ?? 0
    return {
      id: tab,
      label: labels[tab],
      icon: HOME_TAB_ICONS[tab],
      badge: count > 0,
      accessibilityLabel: count > 0 ? `${labels[tab]}, ${count}` : labels[tab]
    }
  })
  return (
    <TabBar
      tabs={items}
      selected={props.active}
      onSelect={props.onSelect}
      bottomInset={Math.max(props.bottomInset, MIN_BOTTOM_INSET)}
    />
  )
}
