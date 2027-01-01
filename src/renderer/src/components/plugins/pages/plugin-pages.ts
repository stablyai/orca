import { useEffect, useMemo } from 'react'
import { pluginPageArrangementId } from '#shared/plugins/frames/plugin-tab-key'
import type { PluginHostListEntry } from '#shared/plugins/plugin-list-entry'
import { mergeActivityOrder } from '@/components/right-sidebar/activity-bar/activity-bar-arrangement'
import { pluginPanelAccessibleTitle } from '@/components/right-sidebar/plugin-panels/plugin-panel-activity-items'
import { leaveSettingsThen } from '@/components/settings/page/settings-leave-guard'
import { routeAppViewToMainWindow } from '@/lib/workspace/ownership/route-app-view-to-main-window'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import {
  collectActivePluginPanels,
  ensurePluginPanelsLoaded,
  usePluginPanelsStore,
  type ActivePluginPanel
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { selectOpenPluginPage } from '@/store/open-plugin-page'
import type { WorktreeNavHistoryPluginPageEntry } from '@/store/slices/ui/workspace-navigation-history'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  arrangePluginPages,
  type PluginPageLayout,
  type PluginPageMove
} from './plugin-page-arrangement'

export function collectPluginPages(plugins: readonly PluginHostListEntry[]): ActivePluginPanel[] {
  return collectActivePluginPanels(plugins).filter((panel) => panel.placement === 'page')
}

function inSavedOrder(pages: ActivePluginPanel[], saved: readonly string[]): ActivePluginPanel[] {
  const place = new Map(saved.map((id, index) => [id, index]))
  const placeOf = (page: ActivePluginPanel): number =>
    place.get(pluginPageArrangementId(page.tabKey)) ?? saved.length
  return [...pages].sort((a, b) => placeOf(a) - placeOf(b))
}

/** Pages of approved, enabled plugins in the person's order, split by whether their icon is shown. */
export function usePluginPages(): { shown: ActivePluginPanel[]; hidden: ActivePluginPanel[] } {
  const enabled = useAppStoreKey('settings', (settings) => settings?.pluginSystemEnabled === true)
  const plugins = usePluginPanelsStore((state) => state.plugins)
  const order = useAppStoreKey('activityBarOrder')
  const hiddenIds = useAppStoreKey('activityBarHidden')
  useEffect(() => {
    if (enabled) {
      ensurePluginPanelsLoaded()
    }
  }, [enabled])
  return useMemo(() => {
    const pages = enabled ? inSavedOrder(collectPluginPages(plugins), order) : []
    const isHidden = (page: ActivePluginPanel): boolean =>
      isPluginPageHidden(hiddenIds, page.tabKey)
    return { shown: pages.filter((page) => !isHidden(page)), hidden: pages.filter(isHidden) }
  }, [enabled, hiddenIds, order, plugins])
}

export const pluginPageName = (page: ActivePluginPanel): string =>
  pluginPanelAccessibleTitle(page.pluginName.trim() || page.pluginKey, page.title)

/** Names pages where only text tells them apart: a title another page or `taken` also has adds the plugin's name. */
export function pluginPageLabeler(
  pages: readonly ActivePluginPanel[],
  taken: readonly string[]
): (page: ActivePluginPanel) => string {
  const seen = new Set(taken)
  const clashing = new Set<string>()
  for (const { title } of pages) {
    if (seen.has(title)) {
      clashing.add(title)
    }
    seen.add(title)
  }
  return (page) => (clashing.has(page.title) ? pluginPageName(page) : page.title)
}

export function useOpenPluginPage(): WorktreeNavHistoryPluginPageEntry | null {
  return useAppStoreFields(
    ['activeView', 'worktreeNavHistory', 'worktreeNavHistoryIndex'],
    selectOpenPluginPage
  )
}

let watchingLivePages = false
/** Back and Forward read the app store, so the pages that can open are copied there. */
function watchLivePluginPages(): void {
  if (watchingLivePages) {
    return
  }
  watchingLivePages = true
  const sync = ({ plugins, fetchStatus }: ReturnType<typeof usePluginPanelsStore.getState>) => {
    // A list still loading, or that failed to load, leaves the last answer.
    if (fetchStatus !== 'ready') {
      return
    }
    const live = collectPluginPages(plugins).map((page) => page.tabKey)
    if (live.join(',') !== useAppStore.getState().livePluginPages?.join(',')) {
      useAppStore.setState({ livePluginPages: live })
    }
  }
  sync(usePluginPanelsStore.getState())
  usePluginPanelsStore.subscribe(sync)
}

/** Opens a page in the main window, after Settings' own discard check. False when it did not open. */
export async function openPluginPage(tabKey: string): Promise<boolean> {
  if (!isMainWindow()) {
    routeAppViewToMainWindow({ view: 'plugins' })
    return false
  }
  const page = collectPluginPages(usePluginPanelsStore.getState().plugins).find(
    (entry) => entry.tabKey === tabKey
  )
  if (!page) {
    return false
  }
  watchLivePluginPages()
  let opened = false
  const onSettings = (): boolean => useAppStore.getState().activeView === 'settings'
  await leaveSettingsThen(onSettings, () => {
    opened = true
    if (onSettings()) {
      useAppStore.getState().closeSettingsPage()
    }
    const { title, pluginName } = page
    useAppStore
      .getState()
      .recordViewVisit({ kind: 'plugin-page', tabKey: page.tabKey, title, pluginName })
    useAppStore.setState((state) => ({
      activeView: 'plugins',
      previousViewBeforePlugins:
        state.activeView === 'plugins' ? state.previousViewBeforePlugins : state.activeView
    }))
  })
  return opened
}

/** Saves a move once; false when it changes nothing. */
export function savePluginPageMove(
  layout: PluginPageLayout,
  tabKey: string,
  move: PluginPageMove | null
): boolean {
  const saved = useAppStore.getState().activityBarOrder
  const pages = inSavedOrder(collectPluginPages(usePluginPanelsStore.getState().plugins), saved)
  const order = pages.map((page) => page.tabKey)
  const next = arrangePluginPages(order, layout, tabKey, move)
  if (!next) {
    return false
  }
  // Pages of plugins that are off keep their place.
  appStoreActions.setActivityBarOrder(mergeActivityOrder(saved, next.map(pluginPageArrangementId)))
  return true
}

export function setPluginPageHidden(tabKey: string, hide: boolean): void {
  const id = pluginPageArrangementId(tabKey)
  const others = useAppStore.getState().activityBarHidden.filter((hidden) => hidden !== id)
  appStoreActions.setActivityBarHidden(hide ? [...others, id] : others)
}

export const isPluginPageHidden = (hidden: readonly string[], tabKey: string): boolean =>
  hidden.includes(pluginPageArrangementId(tabKey))

/** Focus the first of `tabKeys` still on screen, else the "…" button, else Search. */
export function focusPluginPageIcon(...tabKeys: (string | undefined)[]): void {
  requestAnimationFrame(() => {
    const selectors = [
      ...tabKeys.flatMap((key) => (key ? [`[data-plugin-page="${CSS.escape(key)}"]`] : [])),
      '[data-plugin-pages-more]',
      '[data-app-rail-item="more"]',
      '[data-app-rail-item="customize"]',
      '[data-contextual-tour-target="sidebar-navigation"] button'
    ]
    for (const selector of selectors) {
      const target = document.querySelector<HTMLElement>(selector)
      if (target) {
        target.focus({ preventScroll: true })
        return
      }
    }
  })
}
