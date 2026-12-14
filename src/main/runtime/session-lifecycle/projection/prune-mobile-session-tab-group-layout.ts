import { windowStatusReplicaPool } from '../../session-graph/window-status-replica-pool'
import {
  collectReturnedSessionTabIds,
  sanitizeMobileSessionTabGroups
} from '../../session-tabs/publication/returned-session-tab-groups'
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
import {
  createMobileTerminalPtyLookup,
  type MobileTerminalPtyLookup
} from './mobile-terminal-pty-lookup'
import { endedByUser } from '../../../agent-hooks/server/pane-agent-identity'
import { mobileTerminalTabPaneKey } from './mobile-terminal-tab-pane-key'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredWorkerHandleAgentStatus } from '../../orchestration/addressing/groups/structured-worker-group-addressing'
import {
  retitleStructuredConversationTabs,
  structuredConversationForked
} from '../../session-tabs/chat/structured-conversation-tab-title'
import { structuredConversationTabNamer } from '../../session-tabs/chat/structured-conversation-tab-namer'
import {
  hostMobileTerminalTheme,
  notifyHostMobileTerminalThemeSnapshots
} from './host-mobile-terminal-theme'
import { createLazyRuntimeBrowserEngineSessionTabsReader } from '../../browser/installation/runtime-browser-commands-factory'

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
    snapshot: RuntimeMobileSessionTabsSnapshot,
    projectionHost?: RuntimeMobileSessionProjectionHost
  ): RuntimeMobileSessionTabsResult {
    return this.titledSessionTabsResult(
      inlineRuntimeBrowserTabFavicons(this, this.settleOwedMobileSessionSnapshotVersion(snapshot)),
      this.savedWorkspaceTabs(snapshot.worktree),
      projectionHost
    )
  }

  protected readSessionTabsFrameCacheInputs() {
    return {
      readHostMobileTerminalTheme: () => this.hostMobileTerminalTheme.read(),
      readLivePtyWorktrees: () => this.createPtyLookup().liveWorktrees(),
      savedWorkspaceTabsForWorktree: (w: string) =>
        this.getWorkspaceSessionForWorktree(w)?.unifiedTabs?.[w],
      projectFresh: (s: RuntimeMobileSessionTabsSnapshot, h?: RuntimeMobileSessionProjectionHost) =>
        this.titledSessionTabsResult(
          inlineRuntimeBrowserTabFavicons(this, s),
          this.savedWorkspaceTabs(s.worktree),
          h
        ),
      canVerifyOracle:
        (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
        this.toMobileSessionTabsResult ===
          OrcaRuntimeWithPruneMobileSessionTabGroupLayout.prototype.toMobileSessionTabsResult
    }
  }

  refreshStructuredConversationTabTitle(workspaceId: string, sessionId: string): void {
    // Each teammate's own workspace in the Home retitles its rows as the Home does.
    for (const list of [workspaceId, ...this.personChatTabs.listsOf(workspaceId)]) {
      this.retitleStructuredConversationTabs(list, sessionId)
    }
  }

  private retitleStructuredConversationTabs(workspaceId: string, sessionId: string): void {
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

  private createPtyLookup(): MobileTerminalPtyLookup {
    return createMobileTerminalPtyLookup(
      {
        getById: (ptyId) => this.ptysById.get(ptyId),
        listAll: () => this.ptysById.values()
      },
      () => this.captureTerminalPaneReader(),
      (tab) => this.getMobileTerminalPaneKey(tab)
    )
  }

  protected getMobileSessionProjectionHost(
    ptyLookup?: MobileTerminalPtyLookup
  ): RuntimeMobileSessionProjectionHost {
    const resolvedPtyLookup = ptyLookup ?? this.createPtyLookup()
    const mainWrites = this.captureMainOwnership()
    const engineTabs = createLazyRuntimeBrowserEngineSessionTabsReader()
    return {
      getRendererStatus: (paneKey) =>
        this.authoritativeWindowId ? windowStatusReplicaPool(this).get(paneKey) : undefined,
      tabs: this.tabs,
      leaves: this.leaves,
      ptysById: this.ptysById,
      getPtyAvailability: (ptyId) => this.ptyController?.getPtyAvailability?.(ptyId) ?? null,
      isSessionTitlePublisher: (worktreeId, surfaceId) =>
        this.isSessionTitlePublisher(worktreeId, surfaceId, mainWrites(worktreeId)),
      getLiveBrowserTabs: (worktreeId) => this.getListedBrowserTabsByPageId(worktreeId, engineTabs),
      isRendererOwnedMobileBrowserTab: (...args) => this.isRendererOwnedMobileBrowserTab(...args),
      getProviderSessionRows: (paneKey) => this.getAgentProviderSessionRowsForPaneFn?.(paneKey),
      getProviderSessionSnapshot: () => this.getAgentProviderSessionSnapshotFn?.() ?? [],
      getStatusRows: (paneKey, terminalHandle) =>
        this.publicPaneStatusFn?.(paneKey, terminalHandle) ?? [],
      getLeafKey: (tabId, leafId) => this.getLeafKey(tabId, leafId),
      findPty: (worktreeId, tab, options) => resolvedPtyLookup.findPty(worktreeId, tab, options),
      getRetainedStatus: (paneKey, pty, tab, getRows) =>
        this.getFreshRetainedAgentStatusForMobileTab(paneKey, pty, tab, getRows),
      getTrackedTitle: (ptyId) => this.getUnpersistedTrackedTitleForPty(ptyId),
      getUntypedLaunchSessionOptions: (pty) =>
        this.terminalRunFacts.readUntypedLaunchSessionOptions(pty.ptyId, pty.incarnationId),
      getTitleDisplayClear: (ptyId) => this.getPtyTitleDisplayClear(ptyId),
      issuePtyHandle: (pty) => this.issuePtyHandle(pty),
      recordPty: (ptyId, worktreeId, state) => {
        const recorded = this.recordPtyWorktree(ptyId, worktreeId, state)
        resolvedPtyLookup.invalidate()
        return recorded
      },
      buildPtyStatus: (pty, tab, terminalHandle, retained, getRows) =>
        this.buildPtyMobileAgentStatus(pty, tab, terminalHandle, retained, getRows),
      paneResumeRetired: (paneKey) => endedByUser(this.readPaneAgentIdentity(paneKey)),
      sanitizeGroups: sanitizeMobileSessionTabGroups,
      pruneGroupLayout: (layout, validGroupIds) =>
        this.pruneMobileSessionTabGroupLayout(layout, validGroupIds),
      collectTabIds: collectReturnedSessionTabIds,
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
    options: { allowWorktreeOnlyMatch?: boolean } = {}
  ): RuntimePtyWorktreeRecord | null {
    return this.createPtyLookup().findPty(worktreeId, tab, options)
  }

  protected getMobileTerminalLeafPtyIds(tab: RuntimeMobileSessionTerminalTab): string[] {
    return [tab.ptyId, tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId]].filter(
      (id): id is string => typeof id === 'string' && id.length > 0
    )
  }

  protected getMobileTerminalPaneKey(tab: RuntimeMobileSessionTerminalTab): string {
    return mobileTerminalTabPaneKey(tab)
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

  getAgentStatusTerminalHandleForPaneKey = (paneKey: string): string | undefined =>
    this.getTerminalHandleForPaneKey(paneKey) ?? undefined
}
