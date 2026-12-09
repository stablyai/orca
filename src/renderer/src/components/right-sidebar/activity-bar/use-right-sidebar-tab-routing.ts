import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import type { ActiveRightSidebarTab } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { PluginPanelsFetchStatus } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { normalizeRightSidebarRoute } from '@/store/slices/right-sidebar/right-sidebar-route'
import { resolveRightSidebarEffectiveTab } from './right-sidebar-effective-tab'
import { useInstalledPluginRouteReconciliation } from '../plugin-panels/use-installed-plugin-route-reconciliation'
import type { ActivityBarItem } from './activity-bar-buttons'
import { openBotConnectorPage } from '@/components/bots/bot-connector-page'
import { endSharedBotPendingOpen } from '@/lib/shared-bot-pending-open'

export type RightSidebarTabRouting = {
  effectiveTab: ActiveRightSidebarTab
  selectActivityTab: (tab: ActiveRightSidebarTab, fromKeyboard: boolean) => void
}

export function useRightSidebarTabRouting({
  visibleItems,
  activeFolderWorkspaceKey,
  pluginSystemEnabled,
  pluginFetchStatus,
  installedPluginTabKeys,
  isBotPage
}: {
  visibleItems: ActivityBarItem[]
  isBotPage: boolean
  activeFolderWorkspaceKey: string | null
  pluginSystemEnabled: boolean
  pluginFetchStatus: PluginPanelsFetchStatus
  installedPluginTabKeys: Set<string>
}): RightSidebarTabRouting {
  const rightSidebarTab = useAppStore((s) => s.rightSidebarTab)
  const rightSidebarRouteRequestId = useAppStore((s) => s.rightSidebarRouteRequestId)
  const hasNewWorkspaceRoute = useAppStore(
    (s) =>
      !s.rightSidebarRouteDuringCreation &&
      s.rightSidebarRouteRequestId !== s.rightSidebarHandledRouteRequestId
  )
  const rememberedFolderTab = useAppStore((s) =>
    activeFolderWorkspaceKey ? s.rightSidebarTabByWorktree[activeFolderWorkspaceKey] : null
  )
  const setRightSidebarTab = useAppStore((s) => s.setRightSidebarTab)
  const showRightSidebarFiles = useAppStore((s) => s.showRightSidebarFiles)
  const setRightSidebarEffectiveTab = useAppStore((s) => s.setRightSidebarEffectiveTab)

  // Preserve stored routes when hidden; folder effective-tab memory keeps parent overviews, while authoritative installed-panel keys discard uninstalled plugin routes.
  const normalizedActiveTab = normalizeRightSidebarRoute(rightSidebarTab, {
    installedPluginTabKeys:
      pluginSystemEnabled && pluginFetchStatus === 'ready' ? installedPluginTabKeys : undefined
  }).rightSidebarTab
  const effectiveTab = resolveRightSidebarEffectiveTab({
    normalizedActiveTab,
    visibleItems,
    activeFolderWorkspaceKey,
    rememberedFolderTab: hasNewWorkspaceRoute ? normalizedActiveTab : rememberedFolderTab,
    leadWithFirstTab: isBotPage
  })

  useInstalledPluginRouteReconciliation({
    pluginSystemEnabled,
    fetchStatus: pluginFetchStatus,
    storedTab: rightSidebarTab,
    normalizedTab: normalizedActiveTab,
    setStoredTab: setRightSidebarTab
  })

  // Consume the request with the displayed tab so both survive a Settings or error remount.
  const folderWorkspaceId =
    activeFolderWorkspaceKey && visibleItems.some((item) => item.id === effectiveTab)
      ? activeFolderWorkspaceKey
      : null
  useEffect(() => {
    setRightSidebarEffectiveTab(effectiveTab, {
      requestId: rightSidebarRouteRequestId,
      folderWorkspaceId
    })
  }, [effectiveTab, folderWorkspaceId, rightSidebarRouteRequestId, setRightSidebarEffectiveTab])
  useEffect(() => () => setRightSidebarEffectiveTab(null), [setRightSidebarEffectiveTab])

  const selectActivityTab = (tab: ActiveRightSidebarTab, fromKeyboard: boolean): void => {
    // The user picked another panel: a remembered shared-agent click no longer holds this one.
    if (tab !== effectiveTab) {
      endSharedBotPendingOpen()
    }
    if (tab === 'explorer') {
      showRightSidebarFiles()
      return
    }
    // Connectors again, while it shows a connector's page: back to the list.
    if (tab === 'bot-connectors' && effectiveTab === 'bot-connectors') {
      openBotConnectorPage(null)
    }
    // A mouse switch leaves focus where it is (#46611); keyboard activation moves into Agents search.
    setRightSidebarTab(tab, { focusVaultSearch: fromKeyboard })
  }

  return { effectiveTab, selectActivityTab }
}
