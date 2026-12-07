import { retireMobileSessionTabSelection } from '../layout/mobile-session-tab-selection'
import { closeCapturedStructuredSession } from '../../agent-session/lifecycle/structured-session-captured-close'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { OrcaRuntimeWithStoredMobileSnapshotHasStalePreservedTab as BrowserOwnership } from '../restoration/mobile-session-publication-preservation'
import type { OrcaRuntimeWithPruneMobileSessionTabGroupLayout as PruneMobileSessionTabGroupLayoutMethods } from '../../session-lifecycle/projection/prune-mobile-session-tab-group-layout'
import type { RuntimeHeadlessTabGroups as HeadlessTabGroupsMethods } from '../layout/headless-tab-group-moves'
import { OrcaRuntimeWithStructuredSessionTabProjection } from './restored-chat-tab-changes'
import type { BrowserTabInfo } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type {
  RuntimeMobileSessionAgentTab,
  RuntimeMobileSessionBrowserTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionRetiredTerminalSurface,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { BrowserSessionTabSelectionOptions } from '../../browser/tabs/browser-tab-create-publication'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { applyBrowserSessionTabSelection } from '../../browser/tabs/browser-session-tab-selection-snapshot'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionCloseCause } from '../../../native-chat/agent-session-wire/termination/structured-agent-session-host-lifetime'
import { chatTabId, type ChatTabChange } from './agent-session-tab-layout'
import * as StartupChatTabBatch from './startup-chat-tab-batch'
import type * as LayoutCommands from '../../terminal/layout/runtime-layout-apply'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { LayoutClientVisibility } from '../../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import {
  captureStructuredSessionPresentation,
  capturedStructuredSessionSavedTabChanges,
  windowlessStructuredSessionTabSaveEligible
} from './structured-session-tab-presentation'
import type { StructuredSessionTabPublicationInput as ChatPublication } from './structured-session-tab-publication'
import type { StructuredSessionSurface } from '../../agent-session/lifecycle/structured-agent-session-close'
import { windowOwns } from '../person/person-workspace-target'
import type { WindowTarget } from '../../client/events/runtime-notifier-binding'

export abstract class OrcaRuntimeWithCloseStructuredAgentSessionTab extends OrcaRuntimeWithStructuredSessionTabProjection {
  protected abstract isHeadlessOwnedMobileBrowserTab(
    ...args: Parameters<BrowserOwnership['isHeadlessOwnedMobileBrowserTab']>
  ): ReturnType<BrowserOwnership['isHeadlessOwnedMobileBrowserTab']>
  protected abstract getMobileSessionPublicationEpochAfterHeadlessBrowserClose(
    ...args: Parameters<
      BrowserOwnership['getMobileSessionPublicationEpochAfterHeadlessBrowserClose']
    >
  ): ReturnType<BrowserOwnership['getMobileSessionPublicationEpochAfterHeadlessBrowserClose']>
  protected abstract getListedBrowserTabsByPageId(worktreeId: string): Map<string, BrowserTabInfo>
  protected abstract getMobileTerminalLeafPtyIds(
    ...args: Parameters<PruneMobileSessionTabGroupLayoutMethods['getMobileTerminalLeafPtyIds']>
  ): ReturnType<PruneMobileSessionTabGroupLayoutMethods['getMobileTerminalLeafPtyIds']>

  protected abstract getMobileTerminalPaneKey(
    ...args: Parameters<PruneMobileSessionTabGroupLayoutMethods['getMobileTerminalPaneKey']>
  ): ReturnType<PruneMobileSessionTabGroupLayoutMethods['getMobileTerminalPaneKey']>

  abstract applyLayoutCommand(
    command: LayoutCommands.WindowLayoutCommand,
    run?: Pick<LayoutCommands.LayoutCommandRunOptions, 'admit'>
  ): Promise<LayoutApplyReply>

  protected ownerPlacementVisibilityFor?: (
    command: LayoutCommands.WindowLayoutCommand
  ) => LayoutClientVisibility | undefined

  abstract answerLayoutWrite<T extends object>(
    request: () => Promise<T>,
    windowKey?: string
  ): Promise<T & { frameSeq: number }>

  protected abstract persistHeadlessTabGroups(
    ...args: Parameters<HeadlessTabGroupsMethods['persistHeadlessTabGroups']>
  ): ReturnType<HeadlessTabGroupsMethods['persistHeadlessTabGroups']>

  protected async closeStructuredAgentSessionTab(
    tab: RuntimeMobileSessionAgentTab,
    cause: StructuredAgentSessionCloseCause,
    surface: StructuredSessionSurface | null
  ): Promise<boolean> {
    const host = getStructuredAgentSessionHost()
    if (!host) {
      return false
    }
    return closeCapturedStructuredSession(host, tab.sessionId, cause, surface, this)
  }

  // Refused echo closes need a newer snapshot so clients restore the still-live mirror they already pruned.
  protected republishMobileSessionTabsSnapshot(worktreeId: string): void {
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (snapshot) {
      this.storeMobileSessionSnapshot(worktreeId, {
        ...snapshot,
        snapshotVersion: snapshot.snapshotVersion + 1
      })
    }
    this.notifyMobileSessionTabsChanged(worktreeId)
  }

  protected getMobileSessionTerminalHandle(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab
  ): string | null {
    const pty = this.findPtyForMobileTerminalTab(worktreeId, tab)
    if (!pty) {
      return null
    }
    return this.handleByPtyId.get(pty.ptyId) ?? this.findHandleForPtyRecord(pty.ptyId)
  }

  protected getMobileSessionTerminalRetirementProof(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab,
    authorizedPty?: RuntimePtyWorktreeRecord
  ): RuntimeMobileSessionRetiredTerminalSurface | null {
    const pty = this.findPtyForMobileTerminalTab(worktreeId, tab) ?? authorizedPty ?? null
    if (!pty || !this.getMobileTerminalLeafPtyIds(tab).includes(pty.ptyId)) {
      return null
    }
    const terminal = this.handleByPtyId.get(pty.ptyId) ?? this.findHandleForPtyRecord(pty.ptyId)
    if (!terminal) {
      return null
    }
    const incarnationId =
      pty.incarnationId ??
      this.getWorkspaceSessionForWorktree(worktreeId)?.terminalPtyIncarnationsByPaneKey?.[
        this.getMobileTerminalPaneKey(tab)
      ]
    return {
      parentTabId: tab.parentTabId,
      leafId: tab.leafId,
      ptyId: pty.ptyId,
      terminal,
      ...(incarnationId ? { incarnationId } : {})
    }
  }

  /** `of`: the workspace (or terminal) whose tabs held it, named before its close removed the tab. */
  protected notifyRendererOfHeadlessTerminalClose(of: WindowTarget, parentTabId: string): void {
    // After main teardown, renderer relay is advisory and cannot block flush or fail the close.
    try {
      this.windowNotifierFor(of)?.closeTerminal(parentTabId, this.tabWorkspaceOf(of))
    } catch (error) {
      console.warn('[runtime] failed to notify renderer after headless terminal close', {
        parentTabId,
        error
      })
    }
  }

  protected isOffscreenMobileSessionBrowserTab(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionBrowserTab
  ): boolean {
    if (!this.offscreenBrowserBackend || !tab.browserPageId) {
      return false
    }
    return this.isHeadlessOwnedMobileBrowserTab(snapshot, tab)
  }

  // Public so runtime-side page release (lease fencing) can prune a tab whose page is gone.
  retireRuntimeOwnedBrowserSessionTab(worktreeId: string, browserPageId: string): boolean {
    // A saved tab is a row clients list even before its page starts.
    const savedTabClosed = this.serveBrowserTabs.closed(worktreeId, browserPageId)
    // Retract client-page rows before the snapshot guard; worktree removal may already have dropped the snapshot.
    this.clientHostedBrowserRows.publish(worktreeId)
    this.persistClientHostedBrowserPagesForWorktree(worktreeId)
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (!snapshot) {
      return savedTabClosed
    }
    const retiredTab = snapshot.tabs.find(
      (candidate): candidate is RuntimeMobileSessionBrowserTab =>
        candidate.type === 'browser' && candidate.browserPageId === browserPageId
    )
    if (!retiredTab) {
      return savedTabClosed
    }
    const nextTabs = snapshot.tabs.filter((candidate) => candidate.id !== retiredTab.id)
    const nextSnapshot = retireMobileSessionTabSelection(
      {
        ...snapshot,
        publicationEpoch: this.getMobileSessionPublicationEpochAfterHeadlessBrowserClose(snapshot),
        snapshotVersion: snapshot.snapshotVersion + 1
      },
      nextTabs,
      new Set([retiredTab.id, retiredTab.browserWorkspaceId])
    )
    this.emitMobileSessionTabsSnapshot(this.storeMobileSessionSnapshot(worktreeId, nextSnapshot))
    return true
  }

  protected async markHeadlessBrowserSessionTabActive(
    worktreeId: string | undefined,
    browserPageId: string,
    options: BrowserSessionTabSelectionOptions
  ): Promise<void> {
    if (!worktreeId) {
      return
    }
    const { targetGroupId, focusesHost } = options
    // Client-placed pages use the registry, not offscreen backing. A teammate's page is picked in
    // their own workspace, never the host's.
    const clientPage = getRuntimeBrowserPageRegistry(this).getPage(browserPageId)
    if (
      (clientPage && !windowOwns(clientPage.workspaceId)) ||
      (!this.offscreenBrowserBackend && !clientPage)
    ) {
      return
    }
    // Hydrate first so the freshly created browser tab is present in the snapshot.
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    const tab = snapshot?.tabs.find(
      (candidate): candidate is RuntimeMobileSessionBrowserTab =>
        candidate.type === 'browser' && candidate.browserPageId === browserPageId
    )
    if (!snapshot || !tab) {
      return
    }
    const {
      snapshot: nextSnapshot,
      groups: nextGroups,
      placedInTargetGroup
    } = applyBrowserSessionTabSelection({
      snapshot,
      tabId: tab.id,
      ...(targetGroupId !== undefined ? { targetGroupId } : {}),
      focusesHost
    })
    this.storeMobileSessionSnapshot(worktreeId, nextSnapshot)
    // Persist browser groups or later rebuilds coalesce them left.
    if (placedInTargetGroup && nextSnapshot.tabGroupLayout) {
      this.persistHeadlessTabGroups(worktreeId, nextGroups, nextSnapshot.tabGroupLayout)
    }
    this.emitMobileSessionTabsSnapshot(nextSnapshot)
    if (options.caller) {
      // Keep shared selection; only the asked-for audience selects the new tab. Unfocused creates lack a caller.
      this.applyMobileSessionTabNavigation(
        await this.getMobileSessionTabsForWorktree(worktreeId, undefined, {
          includeAgentSenders: false
        }),
        tab.id,
        options.caller.navigation,
        options.caller.clientNavigationId,
        options.caller.follows,
        options.caller.showingTabId
      )
    }
  }

  /** Saves a chat's tab in a windowless host's layout, where it is listed from once read there. */
  protected async saveWindowlessAgentSessionTab(
    worktreeId: string,
    chat: Pick<ChatPublication, 'sessionId' | 'agent' | 'placement' | 'tabId'> & {
      eligible?: () => boolean
    }
  ): Promise<boolean> {
    const tabId = chat.tabId ?? chatTabId(chat.sessionId)
    let attempted = false
    await this.changeWindowlessChatTabs(worktreeId, [{ open: { ...chat, tabId } }], () => {
      const session = this.getWorkspaceSessionForWorktree(worktreeId)
      const eligible =
        !!session &&
        chat.eligible?.() !== false &&
        windowlessStructuredSessionTabSaveEligible(chat.sessionId, tabId, session, worktreeId)
      attempted ||= eligible
      return eligible
    })
    return attempted
  }

  captureStructuredAgentSessionPresentation(sessionId: string) {
    return captureStructuredSessionPresentation(sessionId, {
      raw: this.currentLocalStructuredSessionPresentation(sessionId),
      saved: this.store?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)?.unifiedTabs ?? {},
      pending: this.queueChatTabChanges.pendingOpens()
    })
  }

  removeCapturedStructuredSessionSavedTabs(
    sessionId: string,
    targets: readonly { worktreeId: string; tabId: string }[]
  ): void {
    const changesNow = capturedStructuredSessionSavedTabChanges(sessionId, targets, {
      sessionOf: (id) => this.getWorkspaceSessionForWorktree(id),
      currentRaw: () => this.currentLocalStructuredSessionPresentation(sessionId),
      eligible: () => this.passiveStructuredSessionTabChangeEligible({ close: sessionId })
    })
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      this.queueChatTabChanges(changesNow)
    } else {
      for (const queued of changesNow()) {
        this.changeWindowlessChatTabs(queued.worktreeId, [queued.change], queued.eligible)
      }
    }
  }

  // A window saves its own layout whole, chat tabs included; only a host with none saves them here.
  protected changeWindowlessChatTabs(
    worktreeId: string,
    changes: readonly ChatTabChange[],
    eligible?: (change: ChatTabChange) => boolean
  ): Promise<void> {
    return this.changeWindowlessChatTabsBatch([{ worktreeId, changes }], eligible)
  }

  protected changeWindowlessChatTabsBatch(
    entries: readonly { worktreeId: string; changes: readonly ChatTabChange[] }[],
    eligible?: (change: ChatTabChange) => boolean
  ): Promise<void> {
    return StartupChatTabBatch.applyWindowlessChatTabEntries(entries, eligible, {
      queue: (queued) => this.queueChatTabChanges(queued),
      hasAuthoritativeWindow: () => this.hasAuthoritativeWindow(),
      sessionFor: (id) => this.getWorkspaceSessionForWorktree(id),
      hostIdFor: (id) => this.getWorkspaceSessionHostIdForWorktree(id),
      setSessionFor: (id, next) => this.setWorkspaceSessionForWorktree(id, next)
    })
  }

  private readonly queueChatTabChanges = StartupChatTabBatch.createRuntimeChatTabLayoutQueue({
    store: () => this.store,
    sessionOf: (id) => this.getWorkspaceSessionForWorktree(id),
    hostIdOf: (id) => this.getWorkspaceSessionHostIdForWorktree(id),
    hostIdsForTab: (id, tabId) => this.getWorkspaceSessionHostIdsForTab(id, tabId),
    tryHostIdForWorktree: (id) => this.tryGetWorkspaceSessionHostIdForWorktree(id),
    ownerPlacementVisibilityFor: (command) => this.ownerPlacementVisibilityFor?.(command),
    apply: (command, run) => this.applyLayoutCommand(command, run),
    answerLayoutWrite: (request) => this.answerLayoutWrite(request)
  })
}
