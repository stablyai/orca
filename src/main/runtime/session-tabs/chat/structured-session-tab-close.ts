import type { ExplicitClosePtyStops } from '../terminal-retirement/explicit-terminal-close-pty-stops'
import { MainLayoutLaunchTabs } from '../layout/main-layout-agent-launch-tabs'
import { SessionRowTerminals } from '../terminal-retirement/session-row-terminals'
import { MainLayoutRowClose } from '../../session-lifecycle/close/main-layout-row-close'
import { SavedBrowserTabClose } from '../../session-lifecycle/close/saved-browser-tab-close'
import { MobileBrowserTabClose } from '../../session-lifecycle/close/mobile-browser-tab-close'
import { BrowserRowRetirement } from '../layout/browser-row-retirement'
import {
  UnattributedSessionTabClose,
  type SessionTabCloseTarget
} from '../../session-lifecycle/close/refuse-unattributed-mobile-session-tab-close'
import type { RuntimeMobileSessionTabCloseResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { tryCloseRuntimeBrowserEngineTab } from '../../browser/installation/runtime-browser-commands-factory'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import {
  closeMobileEditorSessionTab,
  type MobileEditorSessionTab
} from '../../session-lifecycle/close/close-mobile-editor-session-tab'
import type { TerminalIdentityReadContext } from '../../terminal/query/terminal-identity-read-context'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { OrcaRuntimeWithPruneMobileSessionTabGroupLayout as PruneMobileSessionTabGroupLayoutMethods } from '../../session-lifecycle/projection/prune-mobile-session-tab-group-layout'
import type { SavedHeadlessTabs } from '../layout/saved-headless-tabs'
import { LocalChatTabs } from './local-chat-tabs'
import { OrcaRuntimeWithCloseMobileSessionTab } from '../../session-lifecycle/close/close-mobile-session-tab'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { chatTabId, type ChatTabChange } from './agent-session-tab-layout'
import * as StartupChatTabBatch from './startup-chat-tab-batch'
import type * as LayoutCommands from '../../terminal/layout/runtime-layout-apply'
import type { LayoutClientVisibility } from '../../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import {
  captureStructuredSessionPresentation,
  capturedStructuredSessionSavedTabChanges,
  windowlessStructuredSessionTabSaveEligible
} from './structured-session-tab-presentation'
import type { StructuredSessionTabPublicationInput as ChatPublication } from './structured-session-tab-publication'
import type { WindowTarget } from '../../client/runtime-client-state'

export abstract class OrcaRuntimeWithCloseStructuredAgentSessionTab extends OrcaRuntimeWithCloseMobileSessionTab {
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

  protected abstract readonly savedHeadlessTabs: SavedHeadlessTabs

  protected abstract readonly explicitCloseStops: ExplicitClosePtyStops

  protected readonly localChatTabs = new LocalChatTabs({
    snapshots: this.mobileSessionTabsByWorktree,
    tryGetHostId: (worktreeId) => this.workspaceSessions.tryGetHostId(worktreeId),
    publish: (worktreeId, snapshot) =>
      this.emitMobileSessionTabsSnapshot(this.storeMobileSessionSnapshot(worktreeId, snapshot))
  })

  readonly mainLayoutLaunchTabs = new MainLayoutLaunchTabs({
    getStore: () => this.store,
    getHostIdOfTab: (...tab) => this.getWorkspaceSessionHostIdForTab(...tab),
    getSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    applyLayoutCommand: (command) => this.applyLayoutCommand(command),
    getNotifier: () => this.notifier,
    hasAuthoritativeWindow: () => this.hasAuthoritativeWindow()
  })

  protected readonly sessionRowTerminals = new SessionRowTerminals({
    findPty: (...row) => this.findPtyForMobileTerminalTab(...row),
    handleOfPty: (ptyId) => this.handleByPtyId.get(ptyId) ?? this.findHandleForPtyRecord(ptyId),
    leafPtyIdsOf: (row) => this.getMobileTerminalLeafPtyIds(row),
    paneKeyOf: (row) => this.getMobileTerminalPaneKey(row),
    getSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId)
  })

  protected readonly mainLayoutRowClose = new MainLayoutRowClose({
    getMainSurfaces: () => startedMainTerminalSurfaces(this),
    applyLayoutCommand: (command) => this.applyLayoutCommand(command),
    stop: (...stop) => this.explicitCloseStops.stop(...stop),
    getSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    getRows: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
    storeRows: (...rows) => this.storeMobileSessionSnapshot(...rows),
    notifyRowsChanged: (worktreeId) => this.notifyMobileSessionTabsChanged(worktreeId),
    retirementProofOf: (...row) => this.sessionRowTerminals.retirementProofOf(...row)
  })

  protected readonly savedBrowserTabClose = new SavedBrowserTabClose({
    hasOffscreenBrowser: () => Boolean(this.offscreenBrowserBackend),
    getSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    applyLayoutCommand: (command) => this.applyLayoutCommand(command),
    getServeTabs: () => this.serveBrowserTabs,
    retireRow: (...row) => this.retireRuntimeOwnedBrowserSessionTab(...row)
  })

  protected readonly mobileBrowserTabClose = new MobileBrowserTabClose(
    {
      getClientPage: (pageId) => getRuntimeBrowserPageRegistry(this).getPage(pageId),
      closeEngineTab: (...tab) => tryCloseRuntimeBrowserEngineTab(this, ...tab),
      getAgentBridge: () => this.agentBrowserBridge,
      getOffscreenBrowser: () => this.offscreenBrowserBackend,
      isHeadlessOwned: (...tab) => this.mobileBrowserTabs.isHeadlessOwned(...tab),
      getNotifier: () => this.notifier,
      retireRow: (...row) => this.retireRuntimeOwnedBrowserSessionTab(...row)
    },
    this.savedBrowserTabClose
  )

  protected abstract cancelScheduledMobileSessionTabsChanged(worktreeId: string): void

  private readonly browserRowRetirement = new BrowserRowRetirement({
    closeSaved: (...page) => this.serveBrowserTabs.closed(...page),
    republishClientRows: (worktreeId) => {
      this.clientHostedBrowserRows.publish(worktreeId)
      this.clientBrowserPageSaves.save(worktreeId)
    },
    getRows: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
    publish: (worktreeId, rows) => {
      let stored = this.storeMobileSessionSnapshot(worktreeId, rows)
      if (this.pendingBrowserMetadata.has(worktreeId)) {
        this.headlessBrowserTabs.reconcile(worktreeId, stored)
        stored = this.mobileSessionTabsByWorktree.get(worktreeId) ?? stored
        this.cancelBrowserMetadataChanges(worktreeId)
        this.cancelScheduledMobileSessionTabsChanged(worktreeId)
      }
      this.emitMobileSessionTabsSnapshot(stored)
    }
  })

  private readonly unattributedTabClose = new UnattributedSessionTabClose({
    homeTabListOf: (person, worktreeId) => this.homeTabListOf(person, worktreeId),
    ownProjectedFrame: (worktreeId, clientNavigationId) =>
      this.clientTabLists.ownFrame(worktreeId, clientNavigationId, false, true),
    emitToClient: (frame, clientNavigationId) =>
      this.emitMobileSessionTabsSnapshotToClient(frame, clientNavigationId),
    republish: (worktreeId) => this.republishMobileSessionTabsSnapshot(worktreeId)
  })

  refuseUnattributedMobileSessionTabClose(
    tabId: string,
    caller: SessionTabCloseTarget
  ): Promise<RuntimeMobileSessionTabCloseResult> {
    return this.unattributedTabClose.refuse(tabId, caller)
  }

  protected async closeMobileEditorSessionTab(
    worktreeId: string,
    tab: MobileEditorSessionTab,
    force: boolean | undefined
  ): Promise<void> {
    const notifier = this.notifier
    await closeMobileEditorSessionTab(
      this,
      {
        ...(notifier?.closeSessionTab
          ? {
              closeSessionTabInWindow: (tabId, wt) =>
                notifier.closeSessionTab!(tabId, wt, { force })
            }
          : {}),
        ownsMainLayoutTab: (id, tabId) =>
          startedMainTerminalSurfaces(this)?.ownedTabOf(id, tabId)?.id === tabId,
        applyLayoutCommand: (command) => this.applyLayoutCommand(command)
      },
      worktreeId,
      tab,
      force
    )
  }

  // Public so runtime-side page release (lease fencing) can prune a tab whose page is gone.
  retireRuntimeOwnedBrowserSessionTab(...row: Parameters<BrowserRowRetirement['retire']>): boolean {
    return this.browserRowRetirement.retire(...row)
  }

  protected abstract getPtyRecordForPaneKey(
    paneKey: string,
    context?: TerminalIdentityReadContext
  ): RuntimePtyWorktreeRecord | null

  retireStructuredAgentSessionTabFromSnapshot(
    sessionId: string,
    expectedTabId?: string,
    expectedWorktreeId?: string
  ): boolean {
    return this.localChatTabs.retire(sessionId, expectedTabId, expectedWorktreeId)
  }

  currentLocalStructuredSessionPresentation(
    sessionId: string
  ): { worktreeId: string; tabId: string } | null {
    return this.localChatTabs.presentation(sessionId)
  }

  hasPublishedStructuredAgentSessionTab(
    workspaceId: string,
    sessionId: string,
    expectedTabId?: string | null
  ): boolean {
    return this.localChatTabs.isPublished(workspaceId, sessionId, expectedTabId)
  }

  isActiveStructuredAgentSessionTab(workspaceId: string, sessionId: string): boolean {
    return this.localChatTabs.isActive(workspaceId, sessionId)
  }

  canSaveMainLayout(): boolean {
    return typeof this.store?.applyLayoutCommand === 'function'
  }

  /** Whether a running process holds this pane now: such a pane is attached to, never launched into. */
  hasLiveTerminalForPaneKey(paneKey: string, context?: TerminalIdentityReadContext): boolean {
    return this.getLivePtyIdForPaneKey(paneKey, context) !== null
  }

  getLivePtyIdForPaneKey(paneKey: string, context?: TerminalIdentityReadContext): string | null {
    const pty = this.getPtyRecordForPaneKey(paneKey, context)
    if (!pty) {
      return null
    }
    // Main's bound terminal may survive listing gaps; only certified exit frees its pane.
    const live = this.getPtyLivenessVerdict(pty.ptyId)?.status !== 'exited'
    return live ? pty.ptyId : null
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
      eligible: () => this.localChatTabs.mayChangeSavedTab({ close: sessionId })
    })

    this.queueChatTabChanges(changesNow)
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
