import { rendererStatusGraphAccepted } from '../agent-status/renderer-status-publication'
import { syncedPaneTitleFields } from '@/store/terminals/tabs/presentation/renderer-owned-pane-title'
import { warnTerminalLifecycleAnomaly } from '@/lib/terminal/layout/terminal-lifecycle-diagnostics'
import { serializePaneTree } from '@/lib/terminal/layout/terminal-layout-dom-serialization'
import { getSystemPrefersDark } from '@/lib/terminal/appearance/terminal-theme'
import { applyNativeChatLaunchDraftResolved } from '../native-chat/launch-drafts/native-chat-launch-draft-runtime-resolution'
import { buildMobileSessionTabSnapshots } from './mobile-session-snapshots'
import { mobileSessionPublicationInputs } from './mobile-session-publication-inputs'
import {
  commitMobileSessionPublication,
  partitionMobileSessionPublication
} from './mobile-session-publication-diff'
import { isWebOnlyMirroredTerminalTab } from './mobile-session-surfaces'
import { resolveRuntimeTerminalTitle } from './sync-projections'
import { getCachedTerminalGroupGridSizes } from './terminal-group-grid-sizes'
import { deliveredAgentSenderRevision } from '../native-chat/agent-senders/agent-sender-publication-patch'
import { applyAgentSenderPublicationDelta } from '../../../../shared/orchestration/mailbox/agent-sender-publication-delta'
import { getProjectSectionCatalogFromState } from './project-section-catalog'
import { addMountedPanes, mainListsWorkspaceTerminals } from './main-owned-terminal-list'
import {
  collectAmbiguousTerminalTabIds,
  findUniqueWorktreeTerminalTab,
  graphState,
  mobilePublicationEpoch,
  NO_TRANSPORT_GRACE_MS
} from './graph-state'
import { appendParkedTerminalTabsToGraph } from './parked-terminal-tab-publication'
import {
  getMountedTerminalTabRegisteredAt,
  mountedTerminalTabEntries
} from '../hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import {
  readLiveRuntimePaneTitle,
  readLiveRuntimePaneTitles,
  readLiveTerminalTabTitle
} from '@/store/keyed-subscriptions/live-tab-title-store'
import { changedWindowWorkspaceViews, commitWindowViewReport } from './window-workspace-views'
import {
  appliedOrchestrationRevision,
  applyOrchestrationReply
} from './orchestration-graph-revision'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import { selectedNativeSessionIds } from '../../../../shared/workspace-layout/selected-native-session-id'
import type { RuntimeRendererSyncWindowGraph } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  activeChatFoldersByWorkspace,
  activeChatHostsByWorkspace
} from './active-chat-folder-publication'

export async function syncRuntimeGraph(): Promise<void> {
  if (!graphState.syncEnabled || !graphState.getStoreState) {
    return
  }
  // The store getter is injected to break the terminal-slice construction cycle.
  const state = graphState.getStoreState()
  const systemPrefersDark = getSystemPrefersDark()
  const ambiguousTerminalTabIds = collectAmbiguousTerminalTabIds(state.tabsByWorktree)
  const generatedTitlesEnabled = state.settings?.tabAutoGenerateTitle === true
  const publicationInputs = mobileSessionPublicationInputs(state, systemPrefersDark)
  const mobileSessionTabs = buildMobileSessionTabSnapshots(
    state,
    systemPrefersDark,
    ambiguousTerminalTabIds,
    publicationInputs
  )
  // Main writes the rows of what it owns; this window reports what it shows.
  const windowViews = changedWindowWorkspaceViews(
    state,
    publicationInputs!,
    ambiguousTerminalTabIds
  )
  const publication = partitionMobileSessionPublication(mobileSessionTabs)
  const fontSize = state.settings?.terminalFontSize ?? 14
  const gridSizes = getCachedTerminalGroupGridSizes(fontSize, state.settings)
  // Switch point: main answers mobileRelay.projectSections from its own catalog.
  const projectSectionCatalog = ORCA_SIDEBAR_INPUTS_IS_MAIN
    ? null
    : getProjectSectionCatalogFromState(state)
  const senderWhole = state.agentSenderPublicationsByHost?.local?.['*']
  const senderBase = senderWhole && deliveredAgentSenderRevision(senderWhole)
  const orchestrationBase = appliedOrchestrationRevision(state)
  graphState.publishedChatFolders = isMainWindow() ? activeChatFoldersByWorkspace(state) : {}
  const graph: RuntimeRendererSyncWindowGraph = {
    tabs: [],
    leaves: [],
    rendererGeneration: mobilePublicationEpoch,
    // The focused workspace plugins read is the main window's, so only it publishes the selection.
    ...(isMainWindow()
      ? {
          activeSessionIdsByWorkspace: selectedNativeSessionIds({
            unifiedTabs: state.unifiedTabsByWorktree,
            tabGroups: state.groupsByWorktree,
            activeGroupIdByWorktree: state.activeGroupIdByWorktree
          }),
          activeSessionFoldersByWorkspace: graphState.publishedChatFolders,
          activeSessionHostsByWorkspace: activeChatHostsByWorkspace(state)
        }
      : {}),
    mobileSessionTabs: publication.changed,
    unchangedMobileSessionWorktrees: publication.unchangedWorktrees,
    ...(gridSizes ? { terminalGroupGridSizes: gridSizes.groups } : {}),
    ...(gridSizes?.singleGroupWorkspace
      ? { singleGroupWorkspaceGridSize: gridSizes.singleGroupWorkspace }
      : {}),
    ...(projectSectionCatalog && projectSectionCatalog !== graphState.publishedProjectSectionCatalog
      ? { projectSectionCatalog }
      : {}),
    ...(windowViews && Object.keys(windowViews.views).length > 0
      ? { viewByWorkspace: windowViews.views }
      : {}),
    // Only what this window applied: main then answers "unchanged" instead of resending rows.
    ...(senderBase ? { agentSenderBase: senderBase } : {}),
    ...(orchestrationBase !== undefined ? { agentOrchestrationBase: orchestrationBase } : {})
  }

  for (const [registrationKey, registeredTab] of mountedTerminalTabEntries()) {
    if (ambiguousTerminalTabIds.has(registeredTab.tabId)) {
      continue
    }
    const tab = findUniqueWorktreeTerminalTab(
      state.tabsByWorktree,
      registeredTab.worktreeId,
      registeredTab.tabId
    )
    if (!tab) {
      continue
    }
    if (isWebOnlyMirroredTerminalTab(tab, state.terminalLayoutsByTabId[registeredTab.tabId])) {
      continue
    }
    const manager = registeredTab.getManager()
    // Main lists this workspace's panes; the window says only which it shows.
    if (mainListsWorkspaceTerminals(state, registeredTab.worktreeId)) {
      addMountedPanes(graph, registeredTab.tabId, manager?.getPanes() ?? [], state)
      continue
    }
    const container = registeredTab.getContainer()
    const activePaneId = manager?.getActivePane()?.id ?? null
    const root =
      container?.firstElementChild instanceof HTMLElement ? container.firstElementChild : null
    graph.tabs.push({
      tabId: registeredTab.tabId,
      worktreeId: registeredTab.worktreeId,
      title: resolveRuntimeTerminalTitle(tab, generatedTitlesEnabled),
      activeLeafId: activePaneId === null ? null : (manager?.getLeafId(activePaneId) ?? null),
      layout: serializePaneTree(root)
    })
    const savedPtyIdsByLeafId =
      state.terminalLayoutsByTabId[registeredTab.tabId]?.ptyIdsByLeafId ?? {}
    for (const pane of manager?.getPanes() ?? []) {
      const leafId = pane.leafId
      const ptyId = registeredTab.getPtyIdForPane(pane.id)
      const savedPtyId = savedPtyIdsByLeafId[leafId] ?? null
      const registeredTime = getMountedTerminalTabRegisteredAt(registrationKey) ?? 0
      if (!ptyId && savedPtyId && Date.now() - registeredTime > NO_TRANSPORT_GRACE_MS) {
        warnTerminalLifecycleAnomaly('mounted terminal leaf has saved PTY but no live transport', {
          tabId: registeredTab.tabId,
          worktreeId: registeredTab.worktreeId,
          leafId,
          paneId: pane.id,
          ptyId: savedPtyId
        })
      }
      const paneTitles =
        readLiveRuntimePaneTitles(state.runtimePaneTitlesByTabId, registeredTab.tabId) ?? {}
      const paneTitleRevs =
        state.runtimePaneTitleAuthoritativeRevisionByTabId?.[registeredTab.tabId]
      graph.leaves.push({
        tabId: registeredTab.tabId,
        worktreeId: registeredTab.worktreeId,
        leafId,
        paneRuntimeId: pane.id,
        ptyId,
        ...syncedPaneTitleFields(paneTitles, paneTitleRevs, pane.id),
        title: resolveRuntimeTerminalTitle(
          tab,
          generatedTitlesEnabled,
          readLiveRuntimePaneTitle(state.runtimePaneTitlesByTabId, registeredTab.tabId, pane.id) ??
            readLiveTerminalTabTitle(tab.id, tab.title)
        )
      })
    }
  }

  appendParkedTerminalTabsToGraph(graph, state, ambiguousTerminalTabIds, generatedTitlesEnabled)

  const resetEpoch = graphState.backendResetEpoch
  try {
    const result = await window.api.runtime.syncWindowGraph(graph)
    if (graphState.backendResetEpoch !== resetEpoch) {
      scheduleTrailingGraphSync()
      return
    }
    rendererStatusGraphAccepted()
    graphState.publishedTerminalGroupGridSizesKey = JSON.stringify(gridSizes ?? null)
    graphState.publishedProjectSectionCatalog =
      projectSectionCatalog ?? graphState.publishedProjectSectionCatalog
    commitWindowViewReport(windowViews)
    commitMobileSessionPublication(mobileSessionTabs, result?.mobileSessionResyncWorktrees)
    const currentState = graphState.getStoreState()
    let needsSenderResync = false
    if (result?.agentSenderDelta) {
      const currentWhole = currentState?.agentSenderPublicationsByHost?.local?.['*']
      const applied =
        currentWhole &&
        applyAgentSenderPublicationDelta(
          currentWhole,
          deliveredAgentSenderRevision(currentWhole),
          result.agentSenderDelta
        )
      if (applied) {
        currentState?.setAgentSenderPublication?.('local', applied)
      } else {
        needsSenderResync = true
      }
    } else if (!result?.agentSenderRevision) {
      currentState?.setAgentSenderPublication?.('local', result?.agentSenderAssociations)
    }
    applyOrchestrationReply(currentState, state, orchestrationBase, result)
    for (const resolution of result?.nativeChatLaunchDraftResolutions ?? []) {
      if (currentState) {
        applyNativeChatLaunchDraftResolved(currentState, {
          type: 'nativeChatLaunchDraftResolved',
          ...resolution
        })
      }
    }
    if (needsSenderResync || result?.mobileSessionResyncWorktrees?.length) {
      scheduleTrailingGraphSync()
    }
  } catch (error) {
    graphState.publishedChatFolders = {}
    console.error('[runtime] Failed to sync renderer graph:', error)
  }
}

let scheduleTrailingGraphSync: () => void = () => undefined
export function setTrailingGraphSyncScheduler(scheduler: () => void): void {
  scheduleTrailingGraphSync = scheduler
}
