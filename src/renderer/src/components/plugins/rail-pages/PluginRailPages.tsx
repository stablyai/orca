import { useLayoutEffect, useMemo, useRef } from 'react'
import { railItemOwningFocus } from '@/components/app-rail/app-rail-focus-ownership'
import {
  APP_RAIL_ICON_SIZE,
  AppRailButton,
  RailItem,
  type AppRailItemId
} from '@/components/app-rail/AppRailButton'
import type { AppRailMoreDestination } from '@/components/app-rail/AppRailMoreMenuContent'
import { partitionAppRail, type AppRailPartition } from '@/components/app-rail/app-rail-overflow'
import {
  pluginPanelAccessibleTitle,
  resolvePluginPanelIcon
} from '@/components/right-sidebar/plugin-panels/plugin-panel-activity-items'
import {
  collectActivePluginPanels,
  usePluginPanels,
  usePluginPanelsStore,
  type ActivePluginPanel
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { usePluginPageRoute } from '@/store/plugins/navigation/plugin-page-route'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { isOrcaRailName } from './orca-rail-names'
import { openPluginPage } from './plugin-page-navigation'

type PluginRail<Id> = {
  /** Orca's own current page; null while the Plugins view shows a plugin's page instead. */
  currentDestination: Id | null
  /** Changes with the set of pages, shown or folded. */
  key: string
  /** Counts plugin pages after Orca's own, so a short rail folds them first. */
  partition: (builtIns: readonly unknown[], capacity: number) => AppRailPartition
  /** What the rail shows of both, in order, for its arrow keys and focus. */
  items: <Item>(
    partition: AppRailPartition,
    builtIns: readonly Item[]
  ) => (Item | `plugin:${string}`)[]
  /** The open page's button, or More when it is folded: where Tab enters the rail. */
  activeItem: (partition: AppRailPartition, builtIns: readonly unknown[]) => AppRailItemId | null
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

const pluginPagesKey = (panels: readonly ActivePluginPanel[]): string =>
  panels
    .filter((panel) => panel.page)
    .map((panel) => panel.tabKey)
    .join()

/** The rail item that had focus before a change was drawn. Noted here when the plugin pages change:
 *  turning a plugin off can remove its focused button, or the last reason for More. */
export function usePluginRailFocusOwner(
  toolbarRef: React.RefObject<HTMLElement | null>
): React.RefObject<AppRailItemId | null> {
  const ownerRef = useRef<AppRailItemId | null>(null)
  useLayoutEffect(() => {
    const read = (): string =>
      useAppStore.getState().settings?.pluginSystemEnabled === true
        ? pluginPagesKey(collectActivePluginPanels(usePluginPanelsStore.getState().plugins))
        : ''
    let key = read()
    const sample = (): void => {
      const next = read()
      if (next !== key && toolbarRef.current) {
        ownerRef.current = railItemOwningFocus(toolbarRef.current) ?? ownerRef.current
      }
      key = next
    }
    const stopPlugins = usePluginPanelsStore.subscribe(sample)
    const stopSettings = subscribeAppStoreKeys(['settings'], sample)
    return () => {
      stopPlugins()
      stopSettings()
    }
  }, [toolbarRef])
  return ownerRef
}

/** The enabled plugins' pages for the app rail, in install order below Orca's own. */
export function usePluginRail<Id>(builtIn: Id | null): PluginRail<Id> {
  const t = useTranslate()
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
      .map((panel) => {
        const name = panel.pluginName.trim() || panel.pluginKey
        const label = pluginPanelAccessibleTitle(name, panel.title)
        return {
          tabKey: panel.tabKey,
          // As in the sidebar, a plugin's entry never reads as one of Orca's own.
          label: isOrcaRailName(label, t) ? `${label} (${panel.pluginKey})` : label,
          Icon: resolvePluginPanelIcon(panel.icon, panel.iconPath),
          current: panel.tabKey === shown
        }
      })
    return {
      key: pluginSystemEnabled ? pluginPagesKey(panels) : '',
      partition: (builtIns: readonly unknown[], capacity: number) =>
        partitionAppRail(builtIns.length + pages.length, Math.max(0, capacity)),
      items: <Item,>(partition: AppRailPartition, builtIns: readonly Item[]) => [
        ...builtIns.slice(0, partition.shownDestinations),
        ...pages.slice(0, pagesShown(partition, builtIns)).map(({ tabKey }) => tabKey)
      ],
      activeItem: (partition: AppRailPartition, builtIns: readonly unknown[]) => {
        const index = pages.findIndex((page) => page.current)
        return index < pagesShown(partition, builtIns) ? (pages[index]?.tabKey ?? null) : 'more'
      },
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
  }, [panels, pluginSystemEnabled, shown, t])
  return { ...rail, currentDestination: shown === null ? builtIn : null }
}
