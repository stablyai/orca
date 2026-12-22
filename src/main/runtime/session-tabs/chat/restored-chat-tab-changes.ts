import { OrcaRuntimeWithCloseMobileSessionTab } from '../../session-lifecycle/close/close-mobile-session-tab'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import {
  isReopenedChatTabId,
  structuredAgentSessionHostTabId
} from '../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import type { FocusEditorTabOptions } from '../../client/events/runtime-notifier-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import { resolveLocalStructuredSessionSnapshotKey } from '../restoration/mobile-session-structured-alias-merge'
import { retireStructuredAgentSessionTabFrom } from './structured-agent-session-tab-retirement'
import { chatTabChangesMatchingIndex } from './structured-agent-session-tab-index-seed'
import { chatTabId, type ChatTabChange } from './agent-session-tab-layout'
import { structuredSessionTabRetired } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-custody'

type ChatTabOpen = Extract<ChatTabChange, { open: unknown }>['open']

/** Chat-tab changes that make each worktree's saved tabs match the restored sessions. */
export function restoredChatTabChanges(
  savedTabsByWorktree: Parameters<typeof chatTabChangesMatchingIndex>[0],
  host: ReturnType<typeof getStructuredAgentSessionHost>,
  restored: readonly { workspaceId: string; sessionId: string; agent: ChatTabOpen['agent'] }[],
  live: (id: string) => boolean = () => false
): Map<string, ChatTabChange[]> {
  return chatTabChangesMatchingIndex(
    savedTabsByWorktree,
    restored.map((session) => ({
      worktreeId: session.workspaceId,
      open: {
        sessionId: session.sessionId,
        agent: session.agent,
        tabId: chatTabId(session.sessionId)
      }
    })),
    // A chat a newer Orca wrote is only unreadable here, so it keeps its tab.
    (sessionId) =>
      !!host &&
      structuredSessionTabRetired(host, sessionId) &&
      !live(sessionId) &&
      !host.deps?.store?.isSessionUnreadable?.(sessionId)
  )
}

export abstract class OrcaRuntimeWithStructuredSessionTabProjection extends OrcaRuntimeWithCloseMobileSessionTab {
  protected passiveStructuredSessionTabChangeEligible(change: ChatTabChange): boolean {
    const host = getStructuredAgentSessionHost()
    if ('open' in change) {
      return (
        !!host?.isSessionTabVisible(change.open.sessionId) &&
        chatTabId(change.open.sessionId) === change.open.tabId
      )
    }
    return (
      !!host &&
      structuredSessionTabRetired(host, change.close) &&
      !host.deps.store.isSessionUnreadable(change.close) &&
      !this.hasCurrentLocalStructuredSessionTab(change.close)
    )
  }

  /** Prune runtime snapshots after proven close/release; durable visibility alone leaves dead chat rows. Renderer-free for startup reconciliation and orchestration cleanup. */
  retireStructuredAgentSessionTabFromSnapshot(
    sessionId: string,
    expectedTabId?: string,
    expectedWorktreeId?: string
  ): boolean {
    if (!expectedTabId) {
      return false
    }
    let retired = false
    for (const [worktreeId, snapshot] of this.mobileSessionTabsByWorktree) {
      if (
        (expectedWorktreeId && !worktreeIdsEqual(expectedWorktreeId, worktreeId)) ||
        this.workspaceSessions.tryGetHostId(worktreeId) !== LOCAL_EXECUTION_HOST_ID
      ) {
        continue
      }
      const nextSnapshot = retireStructuredAgentSessionTabFrom(snapshot, sessionId, expectedTabId)
      if (!nextSnapshot) {
        continue
      }
      this.emitMobileSessionTabsSnapshot(this.storeMobileSessionSnapshot(worktreeId, nextSnapshot))
      retired = true
    }
    return retired
  }

  private readonly localStructuredTabs = new WeakMap<
    readonly RuntimeMobileSessionSnapshotTab[],
    ReadonlyMap<string, string>
  >()

  protected hasCurrentLocalStructuredSessionTab(sessionId: string): boolean {
    try {
      return this.currentLocalStructuredSessionPresentation(sessionId) !== null
    } catch {
      return false
    }
  }

  private sessionTabIdsOfSnapshot(
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): ReadonlyMap<string, string> {
    let ids = this.localStructuredTabs.get(snapshot.tabs)
    if (!ids) {
      const next = new Map<string, string>()
      for (const tab of snapshot.tabs) {
        if (tab.type === 'agent-session') {
          next.set(tab.sessionId, tab.id)
        }
      }
      this.localStructuredTabs.set(snapshot.tabs, next)
      ids = next
    }
    return ids
  }

  canSaveMainLayout(): boolean {
    return typeof this.store?.applyLayoutCommand === 'function'
  }

  private localStructuredSessionSnapshot(
    workspaceId: string
  ): RuntimeMobileSessionTabsSnapshot | undefined {
    if (
      !this.mobileSessionTabsByWorktree.has(workspaceId) &&
      this.mobileSessionTabsByWorktree.worktreeIdsForIdentity(workspaceId).size === 0
    ) {
      return undefined
    }
    const snapshotWorktreeId = resolveLocalStructuredSessionSnapshotKey(
      this.mobileSessionTabsByWorktree,
      (id) => this.workspaceSessions.tryGetHostId(id),
      workspaceId
    )
    return this.mobileSessionTabsByWorktree.get(snapshotWorktreeId)
  }

  hasPublishedStructuredAgentSessionTab(
    workspaceId: string,
    sessionId: string,
    expectedTabId?: string | null
  ): boolean {
    const snapshot = this.localStructuredSessionSnapshot(workspaceId)
    const publishedTabId = snapshot ? this.sessionTabIdsOfSnapshot(snapshot).get(sessionId) : null
    if (!publishedTabId) {
      return false
    }
    return expectedTabId &&
      (isReopenedChatTabId(expectedTabId) || isReopenedChatTabId(publishedTabId))
      ? publishedTabId === expectedTabId
      : true
  }

  /** Whether the chat's tab is the one its workspace has active, as the window last published it. */
  isActiveStructuredAgentSessionTab(workspaceId: string, sessionId: string): boolean {
    const snapshot = this.localStructuredSessionSnapshot(workspaceId)
    return (
      !!snapshot?.activeTabId &&
      this.sessionTabIdsOfSnapshot(snapshot).get(sessionId) === snapshot.activeTabId
    )
  }

  /** The window follows a listed active chat only on its own intent (#5435), so a focused launch names it.
   *  `inPlace` selects it in its own workspace while the window stays where it is. True when a window
   *  took the request. */
  focusLaunchedChatInHostWindow(
    worktreeId: string,
    sessionId: string,
    options: FocusEditorTabOptions = { userInitiated: true }
  ): boolean {
    const tabId = structuredAgentSessionHostTabId(sessionId)
    return this.windowNotifierFor(worktreeId)?.focusEditorTab?.(tabId, worktreeId, options) === true
  }

  /** Shows an open chat's workspace and selects its tab, as `focusTerminal` reveals a pane: false when
   *  the tab is not open, no window took it, or a newer focus request won. */
  async focusStructuredAgentSessionTab(
    workspaceId: string,
    sessionId: string,
    assertCallerActive?: () => void
  ): Promise<boolean> {
    // A closed chat must not cancel a pending focus it would never claim.
    if (!this.hasPublishedStructuredAgentSessionTab(workspaceId, sessionId)) {
      return false
    }
    return this.terminalFocusNavigationCoalescer.run({
      key: sessionId,
      resolveSuperseded: () => false,
      run: async (ctx) => {
        if (
          !ctx.isCurrent() ||
          !this.hasPublishedStructuredAgentSessionTab(workspaceId, sessionId)
        ) {
          return false
        }
        assertCallerActive?.()
        return this.focusLaunchedChatInHostWindow(workspaceId, sessionId) && ctx.isCurrent()
      }
    })
  }

  currentLocalStructuredSessionPresentation(
    sessionId: string
  ): { worktreeId: string; tabId: string } | null {
    const record = getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)
    if (
      !record ||
      record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
      this.workspaceSessions.tryGetHostId(record.location.workspaceId) !== LOCAL_EXECUTION_HOST_ID
    ) {
      throw new Error('Chat presentation scope is unavailable')
    }
    const snapshotWorktreeId = resolveLocalStructuredSessionSnapshotKey(
      this.mobileSessionTabsByWorktree,
      (id) => this.workspaceSessions.tryGetHostId(id),
      record.location.workspaceId
    )
    const snapshot = this.mobileSessionTabsByWorktree.get(snapshotWorktreeId)
    if (!snapshot) {
      return null
    }
    const tabId = this.sessionTabIdsOfSnapshot(snapshot).get(sessionId)
    return tabId ? { worktreeId: snapshotWorktreeId, tabId } : null
  }
}
