import type { ChatCloseSkipReason } from '../../../../shared/agent-conversations/agent-chat-close-result'
import { savedSessionId } from '../../agent-session/lifecycle/saved-structured-agent-session-restoration'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import { OrcaRuntimeWithCloseMobileSessionTab } from '../../session-lifecycle/close/close-mobile-session-tab'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { resolveLocalStructuredSessionSnapshotKey } from '../restoration/mobile-session-structured-alias-merge'
import { retireStructuredAgentSessionTabFrom } from './structured-agent-session-tab-retirement'
import { chatTabChangesMatchingIndex } from './structured-agent-session-tab-index-seed'
import { chatTabId, type ChatTabChange } from './agent-session-tab-layout'
import { structuredSessionTabRetired } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-custody'

// Rows saved under every spelling of the worktree: a guard that misses an alias would fail open.
function underWorktree<T>(byWorktree: Record<string, T[]> | undefined, worktreeId: string): T[] {
  return Object.entries(byWorktree ?? {}).flatMap(([key, rows]) =>
    key === worktreeId || worktreeIdsEqual(key, worktreeId) ? rows : []
  )
}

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

  // Without a pairing registry no phone can have been shown anything.
  private unrecordedPhoneExposure: () => boolean = () => false

  /** A phone paired on an older host was shown workspaces nobody recorded; unknown counts as shown. */
  setUnrecordedPhoneExposureSource(source: () => boolean): void {
    this.unrecordedPhoneExposure = source
  }

  readChatCloseProtection(
    sessionId: string,
    worktreeId: string,
    ids: ReadonlySet<string>
  ): ChatCloseSkipReason | null {
    const snapshots = [
      ...new Set([
        worktreeId,
        ...this.mobileSessionTabsByWorktree.worktreeIdsForIdentity(worktreeId)
      ])
    ].flatMap((key) => this.mobileSessionTabsByWorktree.get(key) ?? [])
    const session = this.getWorkspaceSessionForWorktree(worktreeId)
    const raw = snapshots.flatMap((snapshot) =>
      snapshot.tabs.filter((row) => row.type === 'agent-session' && row.sessionId === sessionId)
    )
    const saved = underWorktree(session?.unifiedTabs, worktreeId).filter(
      (tab) => savedSessionId(tab) === sessionId
    )
    for (const [otherWorktree, otherSnapshot] of this.mobileSessionTabsByWorktree) {
      if (
        otherSnapshot.tabs.some(
          (tab) =>
            tab.type === 'agent-session' &&
            (ids.has(tab.id) || tab.sessionId === sessionId) &&
            (!worktreeIdsEqual(otherWorktree, worktreeId) || tab.sessionId !== sessionId)
        )
      ) {
        return 'ambiguous_pane'
      }
    }
    if (raw.length > 1 || saved.length > 1 || [...raw, ...saved].some((tab) => !ids.has(tab.id))) {
      return 'ambiguous_pane'
    }
    if (!(raw.length || saved.length)) {
      return 'unverified'
    }
    if ([...raw, ...saved].some((tab) => tab.isPinned)) {
      return 'pinned'
    }
    // A paired phone, browser or remote desktop keeps its drafts on its own device, where no host probe reaches them.
    if (
      this.unrecordedPhoneExposure() ||
      this.clientSessionTabSelections.hasClientSelection(worktreeId)
    ) {
      return 'paired_client'
    }
    // A recorded focus is a user claim, and the only main-side trace of a composer draft the renderer has not saved.
    if (saved.some((tab) => tab.lastFocusedAt !== undefined)) {
      return 'focused'
    }
    const activeWorktree = session?.activeWorkspaceKey ?? session?.activeWorktreeId
    if (
      this.clientSessionTabSelections.hasSelectedTab(worktreeId, ids) ||
      ((!activeWorktree || worktreeIdsEqual(activeWorktree, worktreeId)) &&
        (raw.some((tab) => tab.isActive) ||
          snapshots.some(
            (snapshot) =>
              ids.has(snapshot.activeTabId ?? '') ||
              (snapshot.tabGroups ?? []).some((group) => ids.has(group.activeTabId ?? ''))
          ) ||
          ids.has(session?.activeTabId ?? '') ||
          underWorktree(session?.tabGroups, worktreeId).some((group) =>
            ids.has(group.activeTabId ?? '')
          )))
    ) {
      return 'focused'
    }
    return null
  }

  /**
   * Moves whenever something that protects a chat changes after a look, even if it changes back:
   * any client selection, a recorded focus, or a pin. A close commits only against the value it looked at.
   */
  readChatCloseRevision(sessionId: string, worktreeId: string): string {
    const saved = underWorktree(
      this.getWorkspaceSessionForWorktree(worktreeId)?.unifiedTabs,
      worktreeId
    ).filter((tab) => savedSessionId(tab) === sessionId)
    const focusedAt = Math.max(0, ...saved.map((tab) => tab.lastFocusedAt ?? 0))
    return `${this.clientSessionTabSelections.revision()}:${focusedAt}:${saved.some((tab) => tab.isPinned)}`
  }

  private readonly localStructuredTabs = new WeakMap<
    RuntimeMobileSessionTabsSnapshot,
    ReadonlyMap<string, string>
  >()

  protected hasCurrentLocalStructuredSessionTab(sessionId: string): boolean {
    try {
      return this.currentLocalStructuredSessionPresentation(sessionId) !== null
    } catch {
      return false
    }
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
    let ids = this.localStructuredTabs.get(snapshot)
    if (!ids) {
      ids = new Map(
        snapshot.tabs.flatMap((tab) =>
          tab.type === 'agent-session' ? [[tab.sessionId, tab.id] as const] : []
        )
      )
      this.localStructuredTabs.set(snapshot, ids)
    }
    const tabId = ids.get(sessionId)
    return tabId ? { worktreeId: snapshotWorktreeId, tabId } : null
  }
}
