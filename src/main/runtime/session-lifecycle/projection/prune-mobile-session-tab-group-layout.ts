import { findUnboundPtyForTab, indexPtysByTabAndPane } from './mobile-session-pty-index'
import { rendererStatusReplica } from '../../session-graph/renderer-status-replica'
import { selectFreshAgentRowForMobileTab } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { OrcaRuntimeWithSavedConversationTitlePublication } from '../../session-tabs/chat/saved-conversation-title-publication'
import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  RuntimeMobileSessionSnapshotTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabGroup,
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { mergeMobileSessionTabGroups } from './mobile-session-tab-merge'
import { buildHeadlessMobileSessionTabGroups } from '../../terminal/surface/mobile-session-layout-projection'
import { projectTabsWithBotHomePins } from './bot-home-pinned-projection'
import { inlineRuntimeBrowserTabFavicons } from './browser-tab-favicon-data-urls'
import type { RuntimeMobileSessionProjectionHost } from './runtime-mobile-session-projection-contract'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { RuntimeAgentRowSnapshot } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import type {
  AgentStatusEntry,
  AgentStatusOrchestrationContext
} from '../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { buildRuntimeMobileAgentStatus } from './runtime-mobile-agent-status-builder'
import { isTerminalLeafId, makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredWorkerHandleAgentStatus } from '../../orchestration/addressing/groups/structured-worker-group-addressing'
import {
  retitleStructuredConversationTabs,
  titleStructuredConversationTabs
} from '../../session-tabs/chat/structured-conversation-tab-title'
import { structuredConversationTabNamer } from '../../session-tabs/chat/structured-conversation-tab-namer'
import {
  hostMobileTerminalTheme,
  notifyHostMobileTerminalThemeSnapshots
} from './host-mobile-terminal-theme'

export abstract class OrcaRuntimeWithPruneMobileSessionTabGroupLayout extends OrcaRuntimeWithSavedConversationTitlePublication {
  private readonly hostMobileTerminalTheme = hostMobileTerminalTheme(this.store, () =>
    notifyHostMobileTerminalThemeSnapshots(
      this.mobileSessionTabListeners.size > 0,
      this.mobileSessionTabsByWorktree.values(),
      () => this.createMobileSessionTabsDelivery(),
      (s) => this.toMobileSessionTabsResult(s),
      () => ++this.mobileSessionTabsChangeSequence
    )
  )

  protected pruneMobileSessionTabGroupLayout(
    layout: TabGroupLayoutNode | null | undefined,
    validGroupIds: ReadonlySet<string>
  ): TabGroupLayoutNode | null {
    if (!layout) {
      return null
    }
    if (layout.type === 'leaf') {
      return validGroupIds.has(layout.groupId) ? layout : null
    }
    const first = this.pruneMobileSessionTabGroupLayout(layout.first, validGroupIds)
    const second = this.pruneMobileSessionTabGroupLayout(layout.second, validGroupIds)
    if (first && second) {
      return { ...layout, first, second }
    }
    return first ?? second
  }

  protected mergeMobileSessionTabGroups(
    worktreeId: string,
    groups: readonly RuntimeMobileSessionTabGroup[],
    tabs: readonly RuntimeMobileSessionSnapshotTab[],
    activeTab: RuntimeMobileSessionTerminalTab | null
  ): RuntimeMobileSessionTabGroup[] {
    return mergeMobileSessionTabGroups(worktreeId, groups, tabs, activeTab)
  }

  protected buildHeadlessMobileSessionTabGroups(
    ...args: Parameters<typeof buildHeadlessMobileSessionTabGroups>
  ): ReturnType<typeof buildHeadlessMobileSessionTabGroups> {
    return buildHeadlessMobileSessionTabGroups(...args)
  }

  /** Transforms an internal mobile session tab snapshot into a sanitized client payload, resolving launch-agent ownership and normalizing titles. */
  protected toMobileSessionTabsResult(
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsResult {
    snapshot = titleStructuredConversationTabs(
      inlineRuntimeBrowserTabFavicons(this, this.settleOwedMobileSessionSnapshotVersion(snapshot)),
      structuredConversationTabNamer(snapshot.worktree, this.savedWorkspaceTabs(snapshot.worktree)),
      structuredConversationForked
    )
    return projectTabsWithBotHomePins(this.store, snapshot, this.getMobileSessionProjectionHost())
  }

  refreshStructuredConversationTabTitle(workspaceId: string, sessionId: string): void {
    const snapshotWorktreeId = this.resolveLocalStructuredSessionSnapshotWorktreeId(workspaceId)
    const snapshot = this.mobileSessionTabsByWorktree.get(snapshotWorktreeId)
    if (!snapshot) {
      return
    }
    // An older fork's shown name reads its source's, so the source's open forks retitle with it.
    const store = getStructuredAgentSessionHost()?.deps?.store
    const nameFor = structuredConversationTabNamer(
      snapshotWorktreeId,
      this.savedWorkspaceTabs(snapshotWorktreeId)
    )
    const names = new Map([[sessionId, nameFor(sessionId)]])
    for (const tab of snapshot.tabs) {
      if (
        tab.type === 'agent-session' &&
        store?.getConversation(tab.sessionId)?.forkedFrom?.sessionId === sessionId
      ) {
        names.set(tab.sessionId, nameFor(tab.sessionId))
      }
    }
    const next = retitleStructuredConversationTabs(snapshot, names, structuredConversationForked)
    if (next) {
      this.emitMobileSessionTabsSnapshot(this.storeMobileSessionSnapshot(snapshotWorktreeId, next))
    }
  }

  private savedWorkspaceTabs(workspaceId: string) {
    return () => this.getWorkspaceSessionForWorktree(workspaceId)?.unifiedTabs?.[workspaceId]
  }

  /** Desktop main: rows main writes take the OS appearance for the `system` theme, as a window's did. */
  followSystemAppearance(
    prefersDark: () => boolean,
    onUpdated: (changed: () => void) => void
  ): void {
    this.hostMobileTerminalTheme.followSystemAppearance(prefersDark, onUpdated)
  }

  protected getMobileSessionProjectionHost(): RuntimeMobileSessionProjectionHost {
    let ptyByTabAndPane: Map<string, RuntimePtyWorktreeRecord> | null = null
    const getPtyByTabAndPane = (): Map<string, RuntimePtyWorktreeRecord> =>
      (ptyByTabAndPane ??= indexPtysByTabAndPane(this.ptysById, (pty) => this.paneOfPty(pty)))
    return {
      getRendererStatus: (paneKey) =>
        this.authoritativeWindowId !== 0 ? rendererStatusReplica(this).get(paneKey) : undefined,
      tabs: this.tabs,
      leaves: this.leaves,
      ptysById: this.ptysById,
      getPtyAvailability: (ptyId) => this.ptyController?.getPtyAvailability?.(ptyId) ?? null,
      isSessionTitlePublisher: (worktreeId, surfaceId) =>
        this.isSessionTitlePublisher(worktreeId, surfaceId),
      getLiveBrowserTabs: (worktreeId) => this.getListedBrowserTabsByPageId(worktreeId),
      isRendererOwnedMobileBrowserTab: (...args) => this.isRendererOwnedMobileBrowserTab(...args),
      getProviderSessionRows: (paneKey) => this.getAgentProviderSessionRowsForPaneFn?.(paneKey),
      getProviderSessionSnapshot: () => this.getAgentProviderSessionSnapshotFn?.() ?? [],
      getStatusRows: (paneKey, terminalHandle) =>
        this.publicPaneStatusFn?.(paneKey, terminalHandle) ?? [],
      getLeafKey: (tabId, leafId) => this.getLeafKey(tabId, leafId),
      findPty: (worktreeId, tab, options) =>
        this.findPtyForMobileTerminalTab(worktreeId, tab, { ...options, getPtyByTabAndPane }),
      getRetainedStatus: (paneKey, pty, tab, getRows) =>
        this.getFreshRetainedAgentStatusForMobileTab(paneKey, pty, tab, getRows),
      getTrackedTitle: (ptyId) => this.getUnpersistedTrackedTitleForPty(ptyId),
      getTitleDisplayClear: (ptyId) => this.getPtyTitleDisplayClear(ptyId),
      issuePtyHandle: (pty) => this.issuePtyHandle(pty),
      recordPty: (ptyId, worktreeId, state) => this.recordPtyWorktree(ptyId, worktreeId, state),
      buildPtyStatus: (pty, tab, terminalHandle, retained, getRows) =>
        this.buildPtyMobileAgentStatus(pty, tab, terminalHandle, retained, getRows),
      sanitizeGroups: (groups, tabs) => this.sanitizeMobileSessionTabGroups(groups, tabs),
      pruneGroupLayout: (layout, validGroupIds) =>
        this.pruneMobileSessionTabGroupLayout(layout, validGroupIds),
      collectTabIds: (tabs) => this.collectReturnedSessionTabIds(tabs),
      hostTerminalTheme: this.hostMobileTerminalTheme.read
    }
  }

  protected buildPtyMobileAgentStatus(
    pty: RuntimePtyWorktreeRecord | null,
    tab: RuntimeMobileSessionTerminalTab,
    terminalHandle: string | null,
    retained: RuntimeAgentRowSnapshot | null,
    getHookRowsForPane: (paneKey: string) => AgentStatusIpcPayload[]
  ): { agentStatus: AgentStatusEntry } | Record<string, never> {
    // Phone status uses display records to include stale-working title clears.
    const displayPty = pty ? this.getPtyDisplayRecord(pty) : null
    return buildRuntimeMobileAgentStatus(
      displayPty,
      tab,
      terminalHandle,
      retained,
      getHookRowsForPane,
      {
        getPaneKey: (candidate) => this.getMobileTerminalPaneKey(candidate),
        getLeaf: (candidate) => {
          const leaf = this.leaves.get(this.getLeafKey(candidate.parentTabId, candidate.leafId))
          return leaf ? this.getLeafDisplayRecord(leaf) : null
        },
        getTrackedTitle: (ptyId) => this.getUnpersistedTrackedTitleForPty(ptyId),
        getPtyTitleObservedAtEpochMs: (ptyId) =>
          ptyId ? (this.ptysById.get(ptyId)?.lastOscTitleEpochMs ?? null) : null,
        getPtyProcessStartedAtEpochMs: (ptyId) => this.terminalRunFacts.readProcessStartedAt(ptyId)
      }
    )
  }

  protected getFreshRetainedAgentStatusForMobileTab(
    paneKey: string,
    pty: RuntimePtyWorktreeRecord | null,
    _tab: RuntimeMobileSessionTerminalTab,
    getRows: (paneKey: string, terminalHandle: string | null) => AgentStatusIpcPayload[]
  ): RuntimeAgentRowSnapshot | null {
    const paneMatch = selectFreshAgentRowForMobileTab({
      paneKey,
      terminalHandle: null,
      hookRows: getRows(paneKey, null)
    })
    if (paneMatch || !pty) {
      return paneMatch
    }
    // OSC may name a leaf or incarnation handle; reuse worktree.ps's non-minting inventory to rejoin central status after tab remints.
    for (const terminalHandle of this.getExistingTerminalHandlesForPtyId(pty.ptyId)) {
      const handleMatch = selectFreshAgentRowForMobileTab({
        paneKey,
        terminalHandle,
        hookRows: getRows(paneKey, terminalHandle)
      })
      if (handleMatch) {
        return handleMatch
      }
    }
    return null
  }

  protected findPtyForMobileTerminalTab(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab,
    options: {
      allowWorktreeOnlyMatch?: boolean
      getPtyByTabAndPane?: () => Map<string, RuntimePtyWorktreeRecord>
    } = {}
  ): RuntimePtyWorktreeRecord | null {
    const snapshotPtyId = tab.ptyId ?? tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId] ?? null
    const paneKey = this.getMobileTerminalPaneKey(tab)
    if (snapshotPtyId) {
      const pty = this.ptysById.get(snapshotPtyId)
      if (!pty) {
        return null
      }
      // Persisted PTY ids can collide after restart; require matching spawn-time pane identity before exposing them.
      if (this.mobileTerminalTabMatchesPty(worktreeId, tab, pty, paneKey)) {
        return pty
      }
      if (options.allowWorktreeOnlyMatch === true && pty.worktreeId === worktreeId) {
        const recorded = this.paneOfPty(pty)
        if (recorded.tabId === null && recorded.paneKey === null) {
          return pty
        }
      }
      return null
    }
    return findUnboundPtyForTab(
      tab.parentTabId,
      tab.leafId,
      this.ptysById,
      (pty) => this.paneOfPty(pty),
      options.getPtyByTabAndPane
    )
  }

  protected getMobileTerminalLeafPtyIds(tab: RuntimeMobileSessionTerminalTab): string[] {
    return [tab.ptyId, tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId]].filter(
      (ptyId): ptyId is string => typeof ptyId === 'string' && ptyId.length > 0
    )
  }

  protected getMobileTerminalPaneKey(tab: RuntimeMobileSessionTerminalTab): string {
    if (isTerminalLeafId(tab.leafId)) {
      return makePaneKey(tab.parentTabId, tab.leafId)
    }
    const legacyPaneId = /^pane:(\d+)$/.exec(tab.leafId)?.[1] ?? null
    return `${tab.parentTabId}:${legacyPaneId ?? tab.leafId}`
  }

  protected mobileTerminalTabMatchesPty(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab,
    pty: RuntimePtyWorktreeRecord,
    paneKey = this.getMobileTerminalPaneKey(tab)
  ): boolean {
    if (pty.worktreeId !== worktreeId) {
      return false
    }
    const recorded = this.paneOfPty(pty)
    return recorded.tabId === tab.parentTabId && recorded.paneKey === paneKey
  }

  // Group resolution probes status; stale handles must return null instead of throwing.
  async getAgentStatusForHandle(handle: string): Promise<string | null> {
    // Structured workers lack panes/titles; use their journal-backed status even after the idle sweep closed the conversation.
    const structured = await structuredWorkerHandleAgentStatus(handle, this._orchestrationDb)
    if (structured !== undefined) {
      return structured
    }
    try {
      const ptyId = this.getTerminalAgentStatusPtyId(handle)
      return this.getTerminalAgentStatusSnapshot(handle, ptyId).titleStatus
    } catch {
      return null
    }
  }

  getAgentStatusOrchestrationContextForPaneKey(
    paneKey: string
  ): AgentStatusOrchestrationContext | undefined {
    const handle = this.getTerminalHandleForPaneKey(paneKey)
    return handle
      ? this.agentOrchestrationProjection.getForHandle(handle, undefined, { paneKey })
      : undefined
  }

  getAgentStatusTerminalHandleForPaneKey(paneKey: string): string | undefined {
    return this.getTerminalHandleForPaneKey(paneKey) ?? undefined
  }
}

function structuredConversationForked(sessionId: string): boolean {
  return !!getStructuredAgentSessionHost()?.deps?.store?.getConversation(sessionId)?.forkedFrom
}
