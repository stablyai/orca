import { useMemo } from 'react'
import { APP_RAIL_ICON_SIZE, AppRailButton, RailItem } from '@/components/app-rail/AppRailButton'
import type { AppRailMoreDestination } from '@/components/app-rail/AppRailMoreMenuContent'
import type { AppRailPartition } from '@/components/app-rail/app-rail-overflow'
import {
  pluginPanelAccessibleTitle,
  resolvePluginPanelIcon
} from '@/components/right-sidebar/plugin-panels/plugin-panel-activity-items'
import { usePluginPanels } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { usePluginPageRoute } from '@/store/plugins/navigation/plugin-page-route'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { openPluginPage } from './plugin-page-navigation'

type PluginRail<Id> = {
  /** Orca's own current page; null while the Plugins view shows a plugin's page instead. */
  currentDestination: Id | null
  /** Counted after Orca's own pages, so a short rail folds plugin pages first. */
  count: number
  /** What the rail shows of both, in order, for its arrow keys and focus. */
  items: <Item>(
    partition: AppRailPartition,
    builtIns: readonly Item[]
  ) => (Item | `plugin:${string}`)[]
  buttons: (
    partition: AppRailPartition,
    builtIns: readonly unknown[],
    tabStop: string | undefined
  ) => React.ReactNode
  /** The pages that did not fit, as rows of the rail's More menu. */
  folded: (partition: AppRailPartition, builtIns: readonly unknown[]) => AppRailMoreDestination[]
}

const pagesShown = (partition: AppRailPartition, builtIns: readonly unknown[]): number =>
  Math.max(0, partition.shownDestinations - builtIns.length)

/** The enabled plugins' pages for the app rail, in install order below Orca's own. */
export function usePluginRail<Id>(builtIn: Id | null): PluginRail<Id> {
  const pluginSystemEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.pluginSystemEnabled === true
  )
  const panels = usePluginPanels()
  const route = usePluginPageRoute((state) => state.tabKey)
  const shown = useAppStoreKey('activeView', (view) => view === 'plugins') ? route : null
  const rail = useMemo(() => {
    const pages = (pluginSystemEnabled ? panels : [])
      .filter((panel) => panel.page)
      .map((panel) => ({
        tabKey: panel.tabKey,
        label: pluginPanelAccessibleTitle(panel.pluginName.trim() || panel.pluginKey, panel.title),
        Icon: resolvePluginPanelIcon(panel.icon, panel.iconPath),
        current: panel.tabKey === shown
      }))
    return {
      count: pages.length,
      items: <Item,>(partition: AppRailPartition, builtIns: readonly Item[]) => [
        ...builtIns.slice(0, partition.shownDestinations),
        ...pages.slice(0, pagesShown(partition, builtIns)).map(({ tabKey }) => tabKey)
      ],
      buttons: (
        partition: AppRailPartition,
        builtIns: readonly unknown[],
        tabStop: string | undefined
      ) =>
        pages.slice(0, pagesShown(partition, builtIns)).map(({ tabKey, label, Icon, current }) => (
          <RailItem key={tabKey} tooltip={label}>
            <AppRailButton
              itemId={tabKey}
              icon={<Icon size={APP_RAIL_ICON_SIZE} className="stroke-[1.75]" />}
              label={label}
              active={current}
              tabStop={tabStop === tabKey}
              onClick={() => openPluginPage(tabKey)}
            />
          </RailItem>
        )),
      folded: (partition: AppRailPartition, builtIns: readonly unknown[]) =>
        pages.slice(pagesShown(partition, builtIns)).map(({ tabKey, label, Icon, current }) => ({
          id: tabKey,
          label,
          icon: <Icon size={14} />,
          current,
          onSelect: () => openPluginPage(tabKey)
        }))
    }
  }, [panels, pluginSystemEnabled, shown])
  return { ...rail, currentDestination: shown === null ? builtIn : null }
}
