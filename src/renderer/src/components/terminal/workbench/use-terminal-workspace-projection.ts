import { useCallback, useEffect, useMemo } from 'react'
import {
  showsWorkspaceCreateControl,
  windowUsesUnifiedSidebar
} from '@/lib/sidebar-section-visibility'
import { useWindowSupportsWorkspaceHeader } from '@/lib/workspace/ownership/window-ownership-client'
import { useWorkspaceListRegionPresent } from '../../app-rail/workspace-list-region-presence'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { hasFeatureInteraction } from '../../../../../shared/feature-education/interactions/feature-interactions'
import { selectHasPromptedAgent } from '@/store/onboarding/prompted-agent-gate'
import { selectStartPageShown } from '@/store/slices/ui/start-page-state'
import { setForegroundTerminalTabIds } from '@/store/terminals/parking/foreground-terminal-tabs'
import { useClientHostedBrowserRows } from '@/runtime/browser/client-hosting/client-hosted-browser-row-state'
import { useTerminalProviderSnapshotCapability } from '../provider-snapshots/use-terminal-provider-snapshot-capability'
import { getEffectiveLayoutForWorktree as getEffectiveLayout } from '@/store/terminals/mounting/split-group-mount'
import { useContextualTour } from '../../contextual-tours/use-contextual-tour'
import { findFocusedSplitLandingGroup } from '@/store/slices/tabs/split-landing-groups'
import type { TerminalWorkspaceStoreController } from './use-terminal-workspace-store-bindings'
import { useWorktreeFiles } from '../workspace-files/use-worktree-files'

// Read every render: the titlebar strip can mount after this host. A hook result is never memoized.
function useTitlebarTabsTarget(): HTMLElement | null {
  return document.getElementById('titlebar-tabs')
}

export function useTerminalWorkspaceProjection(controller: TerminalWorkspaceStoreController) {
  const {
    activeGroupIdByWorktree,
    activeTabId,
    activeTabType,
    activeView,
    activeWorktreeBrowserTabs,
    activeWorktreeId,
    activityTerminalPortals,
    ensureWorktreeRootGroup,
    groupsByWorktree,
    hydrationSucceeded,
    layoutByWorktree,
    openFiles,
    renderedActiveWorktreeId,
    tabsByWorktree,
    workspaceSessionReady
  } = controller
  const foregroundTerminalTabIds = useMemo(() => {
    const ids = new Set<string>()
    if (activeView === 'terminal' && activeTabType === 'terminal' && activeTabId) {
      ids.add(activeTabId)
    }
    for (const portal of activityTerminalPortals) {
      ids.add(portal.tabId)
    }
    return Array.from(ids)
  }, [activeTabId, activeTabType, activeView, activityTerminalPortals])

  useEffect(() => {
    setForegroundTerminalTabIds(foregroundTerminalTabIds)
    return () => setForegroundTerminalTabIds([])
  }, [foregroundTerminalTabIds])

  const tabs = useMemo(
    () =>
      renderedActiveWorktreeId !== null && Object.hasOwn(tabsByWorktree, renderedActiveWorktreeId)
        ? tabsByWorktree[renderedActiveWorktreeId]
        : [],
    [renderedActiveWorktreeId, tabsByWorktree]
  )
  const terminalProviderSnapshotCapabilityRevision = useTerminalProviderSnapshotCapability(
    workspaceSessionReady && hydrationSucceeded
  )
  const titlebarTabsTarget = useTitlebarTabsTarget()

  useEffect(() => {
    if (!activeWorktreeId) {
      return
    }
    ensureWorktreeRootGroup(activeWorktreeId)
  }, [activeWorktreeId, ensureWorktreeRootGroup])

  const worktreeFiles = useWorktreeFiles(openFiles, renderedActiveWorktreeId)
  const worktreeBrowserTabs = activeWorktreeBrowserTabs ?? []
  // Before host layout arrives, paired clients may own browser pages absent on host; include them so they remain closable.
  const worktreeClientHostedBrowserRows = useClientHostedBrowserRows(renderedActiveWorktreeId ?? '')
  const getEffectiveLayoutForWorktree = useCallback(
    (worktreeId: string) =>
      getEffectiveLayout(worktreeId, layoutByWorktree, groupsByWorktree, activeGroupIdByWorktree),
    [activeGroupIdByWorktree, groupsByWorktree, layoutByWorktree]
  )
  const effectiveActiveLayout = renderedActiveWorktreeId
    ? getEffectiveLayoutForWorktree(renderedActiveWorktreeId)
    : undefined
  const activeWorktreeBrowserTabIdsKey = worktreeBrowserTabs.map((tab) => tab.id).join(',')
  const activeContextualTourId = useAppStoreKey('activeContextualTourId')
  const hasSplitTerminalPane = useAppStoreKey('featureInteractions', (featureInteractions) =>
    hasFeatureInteraction(featureInteractions, 'terminal-pane-split')
  )
  const unifiedSidebar = useAppStoreKey('settings', (settings) =>
    windowUsesUnifiedSidebar(settings?.experimentalUnifiedSidebar)
  )
  const sidebarOpen = useAppStoreKey('sidebarOpen')
  const splitLandingGroupIds = useAppStoreKey('splitLandingGroupIds')
  const focusesSplitLanding = Boolean(
    findFocusedSplitLandingGroup(
      { groupsByWorktree, activeGroupIdByWorktree, splitLandingGroupIds },
      activeWorktreeId
    )
  )
  const hasSplitTab = useAppStoreKey('featureInteractions', (featureInteractions) =>
    hasFeatureInteraction(featureInteractions, 'tab-splits')
  )

  const supportsHeader = useWindowSupportsWorkspaceHeader()
  const showsCreateControl = useAppStoreFields(
    ['settings', 'orcaProfileAuthStatus', 'sidebarBody', 'appRailIntroStage'],
    (state) => showsWorkspaceCreateControl(state, supportsHeader)
  )
  const nextTourTipReachable =
    (sidebarOpen && showsCreateControl && !unifiedSidebar) ||
    (!hasSplitTerminalPane && !hasSplitTab)
  const showsAgentSurface = Boolean(
    activeWorktreeId &&
    activeView === 'terminal' &&
    workspaceSessionReady &&
    (activeTabType === 'agent-session' ||
      (activeTabType === 'terminal' && Boolean(activeTabId)) ||
      // Splitting a chat focuses the new pane's landing; the tour continues there.
      focusesSplitLanding)
  )
  const listPresent = useWorkspaceListRegionPresent()
  const hasPromptedAgent = useAppStoreFields(
    ['agentStatusByPaneKey', 'settings'],
    selectHasPromptedAgent
  )
  const startPageShown = useAppStoreFields(['activeView', 'startPages'], selectStartPageShown)
  const sidebarTourEnabled =
    unifiedSidebar &&
    sidebarOpen &&
    showsCreateControl &&
    (startPageShown || (showsAgentSurface && hasPromptedAgent))
  // Whichever lesson starts first leaves the other for a later launch.
  const startedTours = useAppStoreKey('contextualToursStartedThisSession')
  const splitTourStarted = startedTours.includes('workspace-agent-sessions')
  useContextualTour('unified-sidebar', sidebarTourEnabled && listPresent, undefined, {
    interactionActive: unifiedSidebar && showsAgentSurface,
    held: splitTourStarted
  })
  useContextualTour(
    'workspace-agent-sessions',
    showsAgentSurface && nextTourTipReachable,
    'workspace_agent_sessions_visible',
    {
      // Classic opens with where agents start, so only the Unified sidebar's lone split tip waits:
      // a chat for its first prompt, which not every terminal agent reports.
      held:
        unifiedSidebar &&
        ((activeTabType !== 'terminal' && !hasPromptedAgent) ||
          startedTours.includes('unified-sidebar')),
      deferTo: sidebarTourEnabled && !splitTourStarted ? 'unified-sidebar' : undefined,
      // Keep this interaction counted only up to the first split, as before the tour could resume.
      recordFeatureInteraction:
        !(hasSplitTerminalPane || hasSplitTab) ||
        activeContextualTourId === 'workspace-agent-sessions'
    }
  )

  return {
    foregroundTerminalTabIds,
    tabs,
    titlebarTabsTarget,
    worktreeFiles,
    worktreeBrowserTabs,
    worktreeClientHostedBrowserRows,
    getEffectiveLayoutForWorktree,
    effectiveActiveLayout,
    activeWorktreeBrowserTabIdsKey,
    activeContextualTourId,
    terminalProviderSnapshotCapabilityRevision
  }
}

export type TerminalWorkspaceProjectionController = TerminalWorkspaceStoreController &
  ReturnType<typeof useTerminalWorkspaceProjection>
