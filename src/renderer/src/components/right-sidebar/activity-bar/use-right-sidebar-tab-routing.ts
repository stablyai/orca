import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { isPluginPanelTabKey } from '../../../../../shared/plugins/frames/plugin-tab-key'
import { physicalWorkspaceOf } from '../../../../../shared/workspace/identity/person-workspace-key'
import type { ActiveRightSidebarTab } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { normalizeRightSidebarRoute } from '@/store/slices/right-sidebar/right-sidebar-route'
import { resolveRightSidebarEffectiveTab } from './right-sidebar-effective-tab'
import { useInstalledPluginRouteReconciliation } from '../plugin-panels/use-installed-plugin-route-reconciliation'
import type { RightSidebarActivityItems } from './use-right-sidebar-activity-items'
import { openBotConnectorPage } from '@/lib/bots/settings/bot-connector-page'
import { endSharedBotPendingOpen } from '@/lib/shared-bot-pending-open'
import { appStoreActions } from '@/store/actions'
import { selectPendingCreationShown } from '@/lib/workspace/creation/worktree-creation-surface'

// The last route request the panel saw, kept across unmounts: Settings unmounts it, and a request
// made while closed or in Settings (open a bot's Connectors) is still new when the panel mounts.
let seenRouteRequestId = 0

export type RightSidebarTabRouting = {
  effectiveTab: ActiveRightSidebarTab
  selectActivityTab: (tab: ActiveRightSidebarTab, fromKeyboard: boolean) => void
}

// Read the route without consuming a request or starting panel watchers while the shell loads.
export function useRightSidebarTabSelection(
  {
    visibleItems,
    activeFolderWorkspaceKey,
    pluginSystemEnabled,
    pluginFetchStatus,
    installedPluginTabKeys,
    showsHomeTab,
    isGroupHome
  }: RightSidebarActivityItems,
  lastRequestId = seenRouteRequestId,
  folderFallback?: ActiveRightSidebarTab,
  visiblePlugin?: ActiveRightSidebarTab
) {
  const rightSidebarTab = useAppStoreKey('rightSidebarTab')
  const rightSidebarRouteRequestId = useAppStoreKey('rightSidebarRouteRequestId')
  // Preserve stored routes when hidden; folder effective-tab memory keeps parent overviews, while authoritative installed-panel keys discard uninstalled plugin routes.
  const normalizedActiveTab = normalizeRightSidebarRoute(rightSidebarTab, {
    installedPluginTabKeys:
      pluginSystemEnabled && pluginFetchStatus === 'ready' ? installedPluginTabKeys : undefined
  }).rightSidebarTab
  const remembered = useAppStoreEntry('rightSidebarTabByWorktree', activeFolderWorkspaceKey)
  const routeWorktreeId = useAppStoreKey('rightSidebarRouteWorktreeId')
  const requestedFolderTab =
    activeFolderWorkspaceKey &&
    rightSidebarRouteRequestId !== lastRequestId &&
    (!routeWorktreeId || physicalWorkspaceOf(routeWorktreeId) === activeFolderWorkspaceKey)
      ? normalizedActiveTab
      : null
  // A bot jump can keep the live plugin in place. A new route still wins, and the
  // destination's saved tab stays untouched until the user picks a tab there.
  const keepPlugin =
    !requestedFolderTab &&
    showsHomeTab &&
    !isGroupHome &&
    visiblePlugin !== undefined &&
    visibleItems.some((item) => item.id === visiblePlugin)
  const choice = requestedFolderTab ?? remembered ?? null
  const effectiveTab = resolveRightSidebarEffectiveTab({
    normalizedActiveTab,
    visibleItems,
    activeFolderWorkspaceKey,
    // A slow group catalog can first show the folder's stored plugin as a plain folder tab.
    rememberedFolderTab: keepPlugin
      ? visiblePlugin
      : (choice ?? (isGroupHome ? undefined : folderFallback)),
    leadWithFirstTab: showsHomeTab
  })

  return {
    effectiveTab,
    normalizedActiveTab,
    rightSidebarTab,
    rightSidebarRouteRequestId,
    choice,
    keepPlugin
  }
}

export function useRightSidebarTabRouting(
  items: RightSidebarActivityItems,
  showsPanels: boolean
): RightSidebarTabRouting {
  const { activeFolderWorkspaceKey, pluginSystemEnabled, pluginFetchStatus } = items
  // The last shown tab per folder for this mount, used when the folder has no explicit choice.
  const folderFallbacks = useRef<Record<string, ActiveRightSidebarTab>>({})
  const [visiblePlugin, setVisiblePlugin] = useState<ActiveRightSidebarTab>()
  const lastRightSidebarRouteRequestIdRef = useRef(seenRouteRequestId)
  const {
    effectiveTab,
    normalizedActiveTab,
    rightSidebarTab,
    rightSidebarRouteRequestId,
    choice,
    keepPlugin
  } = useRightSidebarTabSelection(
    items,
    lastRightSidebarRouteRequestIdRef.current,
    activeFolderWorkspaceKey ? folderFallbacks.current[activeFolderWorkspaceKey] : undefined,
    visiblePlugin
  )
  const shownPlugin = showsPanels && isPluginPanelTabKey(effectiveTab) ? effectiveTab : undefined
  if (visiblePlugin !== shownPlugin) {
    setVisiblePlugin(shownPlugin)
  }
  const setRightSidebarTab = appStoreActions.setRightSidebarTab
  const showRightSidebarFiles = appStoreActions.showRightSidebarFiles
  const setRightSidebarEffectiveTab = appStoreActions.setRightSidebarEffectiveTab

  useInstalledPluginRouteReconciliation({
    pluginSystemEnabled,
    fetchStatus: pluginFetchStatus,
    storedTab: rightSidebarTab,
    normalizedTab: normalizedActiveTab,
    reconcileTab: appStoreActions.reconcileRightSidebarTab
  })

  // Watch the displayed panel, including fallbacks for hidden stored tabs.
  // Creation shows a placeholder under a plain strip; publishing its fallback tab would start that tab's watchers.
  const creatingWorktree = useAppStore(selectPendingCreationShown)
  useEffect(() => {
    if (!creatingWorktree) {
      setRightSidebarEffectiveTab(effectiveTab)
    }
  }, [creatingWorktree, effectiveTab, setRightSidebarEffectiveTab])
  useEffect(() => () => setRightSidebarEffectiveTab(null), [setRightSidebarEffectiveTab])

  useEffect(() => {
    lastRightSidebarRouteRequestIdRef.current = rightSidebarRouteRequestId
    seenRouteRequestId = rightSidebarRouteRequestId
  }, [rightSidebarRouteRequestId])

  useEffect(() => {
    if (!activeFolderWorkspaceKey || keepPlugin) {
      return
    }
    folderFallbacks.current[activeFolderWorkspaceKey] = effectiveTab
    if (!choice) {
      return
    }
    // Failed refreshes hide panels until retry. Only a ready catalog can reject a plugin choice.
    const pendingPlugin =
      pluginSystemEnabled && pluginFetchStatus !== 'ready' && isPluginPanelTabKey(choice)
    appStoreActions.rememberRightSidebarTab(
      activeFolderWorkspaceKey,
      choice === effectiveTab || pendingPlugin ? choice : null
    )
  }, [
    activeFolderWorkspaceKey,
    effectiveTab,
    choice,
    keepPlugin,
    pluginSystemEnabled,
    pluginFetchStatus
  ])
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
