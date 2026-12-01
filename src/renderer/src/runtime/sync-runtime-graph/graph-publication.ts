import { rendererStatusGraphAccepted } from '../agent-status/renderer-status-publication'
import { syncedPaneTitleFields } from '@/store/terminals/tabs/presentation/renderer-owned-pane-title'
import {
  getEagerPtyBufferHandle,
  getEagerPtyBufferIds,
  hasEagerPtyBuffers
} from '@/components/terminal-pane/pty-transport/delivery/pty-dispatcher'
import { warnTerminalLifecycleAnomaly } from '@/components/terminal-pane/layout/reconciliation/terminal-lifecycle-diagnostics'
import {
  collectParkedTerminalWatcherPtyIds,
  getParkedTerminalWatcherPaneIdsByPtyId
} from '@/components/terminal-pane/parking/output-watchers/terminal-parked-watcher-registry'
import { serializePaneTree } from '@/components/terminal-pane/layout/terminal-layout-dom-serialization'
import { getSystemPrefersDark } from '@/lib/terminal/appearance/terminal-theme'
import { isTerminalLeafId } from '../../../../shared/workspace-layout/stable-pane-id'
import { applyNativeChatLaunchDraftResolved } from '../native-chat/launch-drafts/native-chat-launch-draft-runtime-resolution'
import { resolveTerminalLayoutRoot } from '../hosted-terminals/actions/remote-terminal-layout-resolution'
import { buildMobileSessionTabSnapshots } from './mobile-session-snapshots'
import { withAcknowledgedBrowserPageInventory } from './browser-page-inventory'
import { isWebOnlyMirroredTerminalTab } from './mobile-session-surfaces'
import { resolveRuntimeTerminalTitle } from './sync-projections'
import { getCachedTerminalGroupGridSizes } from './terminal-group-grid-sizes'
import { deliveredAgentSenderRevision } from '../native-chat/agent-senders/agent-sender-publication-patch'
import { getProjectSectionCatalogFromState } from './project-section-catalog'
import {
  addMountedPanes,
  addParkedPanes,
  mainListsWorkspaceTerminals
} from './main-owned-terminal-list'
import {
  collectAmbiguousTerminalTabIds,
  graphState,
  indexTerminalTabsByWorktree,
  mobilePublicationEpoch,
  NO_TRANSPORT_GRACE_MS
} from './graph-state'
import { collectLiveUnmountedTerminalTabs } from './parked-terminal-tab-candidates'
import {
  findRegisteredTerminalTab,
  getMountedTerminalTabRegisteredAt,
  mountedTerminalTabEntries
} from '../hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import {
  readLiveRuntimePaneTitle,
  readLiveRuntimePaneTitles,
  readLiveTerminalTabTitle
} from '@/store/keyed-subscriptions/live-tab-title-store'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { changedActiveGroups } from './active-group-publication'
import {
  appliedOrchestrationRevision,
  applyOrchestrationReply
} from './orchestration-graph-revision'
import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsSnapshot,
  RuntimeRendererSyncWindowGraph
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export async function syncRuntimeGraph(): Promise<void> {
  if (!graphState.syncEnabled || !graphState.getStoreState) {
    return
  }
  // The store getter is injected to break the terminal-slice construction cycle.
  const state = graphState.getStoreState()
  const systemPrefersDark = getSystemPrefersDark()
  const ambiguousTerminalTabIds = collectAmbiguousTerminalTabIds(state.tabsByWorktree)
  const terminalTabsByWorktree = indexTerminalTabsByWorktree(state.tabsByWorktree)
  const generatedTitlesEnabled = state.settings?.tabAutoGenerateTitle === true
  const mobileSessionTabs = buildMobileSessionTabSnapshots(
    state,
    systemPrefersDark,
    ambiguousTerminalTabIds
  )
  const publication = partitionMobileSessionPublication(mobileSessionTabs)
  const gridSizes = getCachedTerminalGroupGridSizes(
    state.settings?.terminalFontSize ?? 14,
    state.settings
  )
  // Switch point: main answers mobileRelay.projectSections from its own catalog.
  const projectSectionCatalog = ORCA_SIDEBAR_INPUTS_IS_MAIN
    ? null
    : getProjectSectionCatalogFromState(state)
  // Switch point: main opens files in the group the window shows, so it hears of each change.
  const activeGroupByWorkspace = ORCA_LAYOUT_OWNER_IS_MAIN
    ? changedActiveGroups(state.activeGroupIdByWorktree, graphState.publishedActiveGroups)
    : undefined
  const senderWhole = state.agentSenderPublicationsByHost?.local?.['*']
  const senderBase = senderWhole && deliveredAgentSenderRevision(senderWhole)
  const orchestrationBase = appliedOrchestrationRevision(state)
  const graph: RuntimeRendererSyncWindowGraph = {
    tabs: [],
    leaves: [],
    rendererGeneration: mobilePublicationEpoch,
    mobileSessionTabs: publication.changed,
    unchangedMobileSessionWorktrees: publication.unchangedWorktrees,
    ...(gridSizes ? { terminalGroupGridSizes: gridSizes.groups } : {}),
    ...(gridSizes?.singleGroupWorkspace
      ? { singleGroupWorkspaceGridSize: gridSizes.singleGroupWorkspace }
      : {}),
    ...(projectSectionCatalog && projectSectionCatalog !== graphState.publishedProjectSectionCatalog
      ? { projectSectionCatalog }
      : {}),
    ...(activeGroupByWorkspace ? { activeGroupByWorkspace } : {}),
    // Only what this window applied: main then answers "unchanged" instead of resending rows.
    ...(senderBase ? { agentSenderBase: senderBase } : {}),
    ...(orchestrationBase !== undefined ? { agentOrchestrationBase: orchestrationBase } : {})
  }

  for (const [registrationKey, registeredTab] of mountedTerminalTabEntries()) {
    if (ambiguousTerminalTabIds.has(registeredTab.tabId)) {
      continue
    }
    const tab = terminalTabsByWorktree.get(registeredTab.worktreeId)?.get(registeredTab.tabId)
    if (!tab) {
      continue
    }
    if (isWebOnlyMirroredTerminalTab(tab, state.terminalLayoutsByTabId[registeredTab.tabId])) {
      continue
    }
    const manager = registeredTab.getManager()
    // Switch point: main lists this workspace's panes; the window says only which it shows.
    if (ORCA_LAYOUT_OWNER_IS_MAIN && mainListsWorkspaceTerminals(state, registeredTab.worktreeId)) {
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

  // Unmounted automation/parked tabs publish saved leaves only with live eager-buffer/watcher proof.
  const parkedWatcherPtyIds = collectParkedTerminalWatcherPtyIds()
  if (parkedWatcherPtyIds.size > 0 || hasEagerPtyBuffers()) {
    const candidateTabs = collectLiveUnmountedTerminalTabs(
      state,
      parkedWatcherPtyIds,
      getEagerPtyBufferIds(),
      ambiguousTerminalTabIds
    )
    for (const { worktreeId, tab } of candidateTabs) {
      const layout = state.terminalLayoutsByTabId[tab.id]
      if (
        findRegisteredTerminalTab(tab.id, worktreeId) !== null ||
        isWebOnlyMirroredTerminalTab(tab, layout)
      ) {
        continue
      }
      const savedPtyIdsByLeafId = layout?.ptyIdsByLeafId
      if (!savedPtyIdsByLeafId) {
        continue
      }
      const liveLeaves = Object.entries(savedPtyIdsByLeafId).filter(
        ([leafId, ptyId]) =>
          typeof ptyId === 'string' &&
          ptyId.length > 0 &&
          isTerminalLeafId(leafId) &&
          (Boolean(getEagerPtyBufferHandle(ptyId)) || parkedWatcherPtyIds.has(ptyId))
      )
      if (liveLeaves.length === 0) {
        continue
      }
      // Switch point: main lists this workspace's panes; the window says only which it parks.
      if (ORCA_LAYOUT_OWNER_IS_MAIN && mainListsWorkspaceTerminals(state, worktreeId)) {
        addParkedPanes(graph, tab.id, liveLeaves, state)
        continue
      }
      const title = resolveRuntimeTerminalTitle(tab, generatedTitlesEnabled)
      const publishedLeafIds = new Set(liveLeaves.map(([leafId]) => leafId))
      const savedActiveLeafId = layout?.activeLeafId
      const parkedPaneIdsByPtyId = getParkedTerminalWatcherPaneIdsByPtyId(tab.id)
      const parkedPaneTitles =
        readLiveRuntimePaneTitles(state.runtimePaneTitlesByTabId, tab.id) ?? {}
      const parkedPaneTitleRevs = state.runtimePaneTitleAuthoritativeRevisionByTabId?.[tab.id]
      graph.tabs.push({
        tabId: tab.id,
        worktreeId,
        title,
        activeLeafId:
          savedActiveLeafId && publishedLeafIds.has(savedActiveLeafId)
            ? savedActiveLeafId
            : liveLeaves[0][0],
        layout: resolveTerminalLayoutRoot({
          authoritativeRoot: layout?.root,
          leafIds: liveLeaves.map(([leafId]) => leafId),
          onSynthesize: (leafCount) =>
            console.warn(
              `[sync-runtime-graph] synthesized a split direction for ${leafCount} unmounted leaves no saved tree placed`
            )
        })
      })
      liveLeaves.forEach(([leafId, ptyId], index) => {
        const parkedPaneId = parkedPaneIdsByPtyId.get(ptyId)
        graph.leaves.push({
          tabId: tab.id,
          worktreeId,
          leafId,
          paneRuntimeId: parkedPaneId ?? index + 1,
          ptyId,
          parked: true,
          ...syncedPaneTitleFields(parkedPaneTitles, parkedPaneTitleRevs, parkedPaneId),
          title
        })
      })
    }
  }

  try {
    const result = await window.api.runtime.syncWindowGraph(graph)
    rendererStatusGraphAccepted()
    graphState.publishedTerminalGroupGridSizesKey = JSON.stringify(gridSizes ?? null)
    graphState.publishedProjectSectionCatalog =
      projectSectionCatalog ?? graphState.publishedProjectSectionCatalog
    if (activeGroupByWorkspace) {
      graphState.publishedActiveGroups = state.activeGroupIdByWorktree
    }
    commitMobileSessionPublication(mobileSessionTabs, result?.mobileSessionResyncWorktrees)
    const currentState = graphState.getStoreState()
    if (!result?.agentSenderRevision) {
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
    if (result?.mobileSessionResyncWorktrees?.length) {
      scheduleTrailingGraphSync()
    }
  } catch (error) {
    console.error('[runtime] Failed to sync renderer graph:', error)
  }
}

let scheduleTrailingGraphSync: () => void = () => undefined
export function setTrailingGraphSyncScheduler(scheduler: () => void): void {
  scheduleTrailingGraphSync = scheduler
}

function partitionMobileSessionPublication(snapshots: RuntimeMobileSessionTabsSnapshot[]): {
  changed: RuntimeMobileSessionTabsPublication[]
  unchangedWorktrees: string[]
} {
  const changed: RuntimeMobileSessionTabsPublication[] = []
  const unchangedWorktrees: string[] = []
  for (const snapshot of snapshots) {
    const published = graphState.publishedMobileSessionSnapshotByWorktree.get(snapshot.worktree)
    if (published === snapshot) {
      unchangedWorktrees.push(snapshot.worktree)
    } else {
      changed.push(withAcknowledgedBrowserPageInventory(snapshot, published))
    }
  }
  return { changed, unchangedWorktrees }
}

function commitMobileSessionPublication(
  snapshots: RuntimeMobileSessionTabsSnapshot[],
  resyncWorktrees: string[] | undefined
): void {
  const published = new Set<string>()
  for (const snapshot of snapshots) {
    published.add(snapshot.worktree)
    graphState.publishedMobileSessionSnapshotByWorktree.set(snapshot.worktree, snapshot)
  }
  for (const worktreeId of graphState.publishedMobileSessionSnapshotByWorktree.keys()) {
    if (!published.has(worktreeId)) {
      graphState.publishedMobileSessionSnapshotByWorktree.delete(worktreeId)
    }
  }
  for (const worktreeId of resyncWorktrees ?? []) {
    graphState.publishedMobileSessionSnapshotByWorktree.delete(worktreeId)
  }
}
