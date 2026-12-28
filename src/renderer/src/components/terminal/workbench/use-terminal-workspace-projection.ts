import { useCallback, useEffect, useMemo } from 'react'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { hasFeatureInteraction } from '../../../../../shared/feature-education/interactions/feature-interactions'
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

  // Frames drop a local empty root group a remote main claims to hold; re-create it so an empty workspace keeps its tab bar.
  const activeWorktreeHasGroups = Boolean(
    activeWorktreeId && (groupsByWorktree[activeWorktreeId]?.length ?? 0) > 0
  )
  useEffect(() => {
    if (!activeWorktreeId || activeWorktreeHasGroups) {
      return
    }
    ensureWorktreeRootGroup(activeWorktreeId)
  }, [activeWorktreeHasGroups, activeWorktreeId, ensureWorktreeRootGroup])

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
  // After a split the owed tip points into the sidebar; don't watch the page for it while it's closed.
  const nextTourTipReachable = useAppStoreFields(
    ['sidebarOpen', 'featureInteractions'],
    (state) =>
      state.sidebarOpen ||
      (!hasFeatureInteraction(state.featureInteractions, 'terminal-pane-split') &&
        !hasFeatureInteraction(state.featureInteractions, 'tab-splits'))
  )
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

  useContextualTour(
    'workspace-agent-sessions',
    Boolean(
      activeWorktreeId &&
      activeView === 'terminal' &&
      workspaceSessionReady &&
      (activeTabType === 'agent-session' ||
        (activeTabType === 'terminal' && Boolean(activeTabId)) ||
        // Splitting a chat focuses the new pane's landing; the tour continues there.
        focusesSplitLanding) &&
      nextTourTipReachable
    ),
    'workspace_agent_sessions_visible',
    {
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
