import { useEffect, useRef, useState } from 'react'
import { useAppStoreEntry, useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { isPluginPanelTabKey } from '#shared/plugins/frames/plugin-tab-key'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import type { ActiveRightSidebarTab } from '#shared/ui-chrome/ui-chrome-types'
import { normalizeRightSidebarRoute } from '@/store/slices/right-sidebar/right-sidebar-route'
import { resolveRightSidebarEffectiveTab } from './right-sidebar-effective-tab'
import { useInstalledPluginRouteReconciliation } from '../plugin-panels/use-installed-plugin-route-reconciliation'
import {
  CREATION_SURFACE_FIELDS,
  OWNER_FIELDS,
  type RightSidebarActivityItems
} from './use-right-sidebar-activity-items'
import { openBotConnectorPage } from '@/lib/bots/settings/bot-connector-page'
import { endSharedBotPendingOpen } from '@/lib/shared-bot-pending-open'
import { appStoreActions } from '@/store/actions'
import { selectPendingCreationShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { selectRightSidebarAwaitsWorkspace } from '@/store/slices/right-sidebar/right-sidebar-visibility'

// The last route request the panel saw, kept across unmounts: Settings unmounts it, and a request
// made while closed or in Settings (open a bot's Connectors) is still new when the panel mounts.
let seenRouteRequestId = 0

const PANEL_TAB_FIELDS = [...CREATION_SURFACE_FIELDS, 'rightSidebarEffectiveTab'] as const

type RightSidebarTabRouting = {
  effectiveTab: ActiveRightSidebarTab
  /** The prior workspace stays active until handoff, so the tab would show that one: a placeholder stands in. */
  awaitsWorkspace: boolean
  /** The mounted panel: under the start page the last one stays, hidden, so going back finds its scroll and search. */
  panelTab: ActiveRightSidebarTab | null
  selectActivityTab: (tab: ActiveRightSidebarTab, fromKeyboard: boolean) => void
}

// Read the route without consuming a request or starting panel watchers while the shell loads.
export function useRightSidebarTabSelection(
  {
    visibleItems,
    activeFolderWorkspaceKey,
    folderTabMemoryKey,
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
  const remembered = useAppStoreEntry('rightSidebarTabByWorktree', folderTabMemoryKey)
  const routeWorktreeId = useAppStoreKey('rightSidebarRouteWorktreeId')
  const requestedFolderTab =
    folderTabMemoryKey &&
    rightSidebarRouteRequestId !== lastRequestId &&
    (!routeWorktreeId || physicalWorkspaceOf(routeWorktreeId) === folderTabMemoryKey)
      ? normalizedActiveTab
      : null
  // Keep the plugin that was visible on the way into a bot. A new route still wins.
  const keepPlugin =
    !requestedFolderTab &&
    showsHomeTab &&
    !isGroupHome &&
    visiblePlugin !== undefined &&
    visibleItems.some((item) => item.id === visiblePlugin)
  const choice = requestedFolderTab ?? remembered ?? null
  // A slow group catalog can first show the folder's stored plugin as a plain folder tab.
  const rememberedFolderTab = keepPlugin
    ? visiblePlugin
    : (choice ?? (isGroupHome ? undefined : folderFallback))
  const folderCovered = folderTabMemoryKey !== activeFolderWorkspaceKey
  const effectiveTab = resolveRightSidebarEffectiveTab({
    normalizedActiveTab,
    visibleItems,
    activeFolderWorkspaceKey: folderTabMemoryKey,
    rememberedFolderTab,
    // The start page's plain strip lacks some folder and bot tabs; its first tab keeps such a panel mounted.
    leadWithFirstTab: showsHomeTab || (folderCovered && rememberedFolderTab !== undefined)
  })
  const awaitsWorkspace = useAppStoreFields(OWNER_FIELDS, (s) =>
    selectRightSidebarAwaitsWorkspace(s, effectiveTab)
  )

  return {
    effectiveTab,
    awaitsWorkspace,
    normalizedActiveTab,
    rightSidebarTab,
    rightSidebarRouteRequestId,
    choice,
    keepPlugin
  }
}

export function useRightSidebarTabRouting(
  items: RightSidebarActivityItems,
  showPanels: boolean
): RightSidebarTabRouting {
  const { activeFolderWorkspaceKey, folderTabMemoryKey, pluginSystemEnabled, pluginFetchStatus } =
    items
  // The last shown tab per folder for this mount, used when the folder has no explicit choice.
  const folderFallbacks = useRef<Record<string, ActiveRightSidebarTab>>({})
  const [visiblePlugin, setVisiblePlugin] = useState<ActiveRightSidebarTab>()
  const lastRightSidebarRouteRequestIdRef = useRef(seenRouteRequestId)
  const {
    effectiveTab,
    awaitsWorkspace,
    normalizedActiveTab,
    rightSidebarTab,
    rightSidebarRouteRequestId,
    choice,
    keepPlugin
  } = useRightSidebarTabSelection(
    items,
    lastRightSidebarRouteRequestIdRef.current,
    folderTabMemoryKey ? folderFallbacks.current[folderTabMemoryKey] : undefined,
    visiblePlugin
  )
  const shownPlugin =
    showPanels && !awaitsWorkspace && isPluginPanelTabKey(effectiveTab) ? effectiveTab : undefined
  if (visiblePlugin !== shownPlugin) {
    setVisiblePlugin(shownPlugin)
  }
  const panelTab = useAppStoreFields(PANEL_TAB_FIELDS, (s) => {
    if (!awaitsWorkspace) {
      return effectiveTab
    }
    return selectPendingCreationShown(s) ? null : s.rightSidebarEffectiveTab
  })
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
  // Creation and the start page show a placeholder under a plain strip; publishing its fallback tab would start that tab's watchers.
  useEffect(() => {
    if (!awaitsWorkspace) {
      setRightSidebarEffectiveTab(effectiveTab)
    }
  }, [awaitsWorkspace, effectiveTab, setRightSidebarEffectiveTab])
  useEffect(() => () => setRightSidebarEffectiveTab(null), [setRightSidebarEffectiveTab])

  useEffect(() => {
    lastRightSidebarRouteRequestIdRef.current = rightSidebarRouteRequestId
    seenRouteRequestId = rightSidebarRouteRequestId
  }, [rightSidebarRouteRequestId])

  useEffect(() => {
    // A panel carried over from the previous workspace is not the bot's saved tab.
    if (!folderTabMemoryKey || keepPlugin) {
      return
    }
    const folderCovered = folderTabMemoryKey !== activeFolderWorkspaceKey
    if (!folderCovered) {
      folderFallbacks.current[folderTabMemoryKey] = effectiveTab
    }
    // Under the start page a tab missing from the plain strip is still the folder's choice.
    if (!choice || (folderCovered && choice !== effectiveTab)) {
      return
    }
    // Failed refreshes hide panels until retry. Only a ready catalog can reject a plugin choice.
    const pendingPlugin =
      pluginSystemEnabled && pluginFetchStatus !== 'ready' && isPluginPanelTabKey(choice)
    appStoreActions.rememberRightSidebarTab(
      folderTabMemoryKey,
      choice === effectiveTab || pendingPlugin ? choice : null
    )
  }, [
    activeFolderWorkspaceKey,
    folderTabMemoryKey,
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

  return { effectiveTab, awaitsWorkspace, panelTab, selectActivityTab }
}
