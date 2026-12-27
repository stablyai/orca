import { useLayoutEffect, useMemo, useRef } from 'react'
import { openPluginPage } from '@/components/plugins/rail-pages/plugin-page-navigation'
import {
  readPluginRailPagesKey,
  usePluginRailPages
} from '@/components/plugins/rail-pages/use-plugin-rail-pages'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { railItemOwningFocus } from './app-rail-focus-ownership'
import { partitionAppRail, type AppRailPartition } from './app-rail-overflow'
import { APP_RAIL_ICON_SIZE, AppRailButton, RailItem, type AppRailItemId } from './AppRailButton'
import type { AppRailMoreDestination } from './AppRailMoreMenuContent'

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

/** The rail item that had focus before a change was drawn. Noted here when the plugin pages change:
 *  turning a plugin off can remove its focused button, or the last reason for More. */
export function usePluginRailFocusOwner(
  toolbarRef: React.RefObject<HTMLElement | null>
): React.RefObject<AppRailItemId | null> {
  const ownerRef = useRef<AppRailItemId | null>(null)
  useLayoutEffect(() => {
    let key = readPluginRailPagesKey()
    const sample = (): void => {
      const next = readPluginRailPagesKey()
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
  const { pages, key, pageShown } = usePluginRailPages()
  const rail = useMemo(() => {
    return {
      key,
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
  }, [key, pages])
  return { ...rail, currentDestination: pageShown ? null : builtIn }
}
