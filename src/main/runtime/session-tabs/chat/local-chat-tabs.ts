import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { isReopenedChatTabId } from '../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import type { MobileSessionSnapshotsByWorktree } from '../publication/mobile-session-snapshots-by-worktree'
import { resolveLocalStructuredSessionSnapshotKey } from '../restoration/mobile-session-structured-alias-merge'
import { retireStructuredAgentSessionTabFrom } from './structured-agent-session-tab-retirement'
import { chatTabId, type ChatTabChange } from './agent-session-tab-layout'
import { structuredSessionTabRetired } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-custody'

export type LocalChatTabsHost = {
  readonly snapshots: MobileSessionSnapshotsByWorktree
  tryGetHostId(worktreeId: string): WorkspaceSessionPartitionId | null
  publish(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void
}

/** The tabs clients are shown for chats that run on this host. */
export class LocalChatTabs {
  private readonly tabIdsByTabList = new WeakMap<
    readonly RuntimeMobileSessionSnapshotTab[],
    ReadonlyMap<string, string>
  >()

  constructor(private readonly host: LocalChatTabsHost) {}

  mayChangeSavedTab(change: ChatTabChange): boolean {
    const host = getStructuredAgentSessionHost()
    if ('open' in change) {
      return (
        !!host?.tabs.isSessionTabVisible(change.open.sessionId) &&
        chatTabId(change.open.sessionId) === change.open.tabId
      )
    }
    return (
      !!host &&
      structuredSessionTabRetired(host, change.close) &&
      !host.deps.store.isSessionUnreadable(change.close) &&
      !this.isPresented(change.close)
    )
  }

  /** Prune runtime snapshots after proven close/release; durable visibility alone leaves dead chat rows. Renderer-free for startup reconciliation and orchestration cleanup. */
  retire(sessionId: string, expectedTabId?: string, expectedWorktreeId?: string): boolean {
    if (!expectedTabId) {
      return false
    }
    let retired = false
    for (const [worktreeId, snapshot] of this.host.snapshots) {
      if (
        (expectedWorktreeId && !worktreeIdsEqual(expectedWorktreeId, worktreeId)) ||
        this.host.tryGetHostId(worktreeId) !== LOCAL_EXECUTION_HOST_ID
      ) {
        continue
      }
      const nextSnapshot = retireStructuredAgentSessionTabFrom(snapshot, sessionId, expectedTabId)
      if (!nextSnapshot) {
        continue
      }
      this.host.publish(worktreeId, nextSnapshot)
      retired = true
    }
    return retired
  }

  isPresented(sessionId: string): boolean {
    try {
      return this.presentation(sessionId) !== null
    } catch {
      return false
    }
  }

  private tabIdsBySession(snapshot: RuntimeMobileSessionTabsSnapshot): ReadonlyMap<string, string> {
    let ids = this.tabIdsByTabList.get(snapshot.tabs)
    if (!ids) {
      const next = new Map<string, string>()
      for (const tab of snapshot.tabs) {
        if (tab.type === 'agent-session') {
          next.set(tab.sessionId, tab.id)
        }
      }
      this.tabIdsByTabList.set(snapshot.tabs, next)
      ids = next
    }
    return ids
  }

  private snapshotOf(workspaceId: string): RuntimeMobileSessionTabsSnapshot | undefined {
    if (
      !this.host.snapshots.has(workspaceId) &&
      this.host.snapshots.worktreeIdsForIdentity(workspaceId).size === 0
    ) {
      return undefined
    }
    const snapshotWorktreeId = resolveLocalStructuredSessionSnapshotKey(
      this.host.snapshots,
      (id) => this.host.tryGetHostId(id),
      workspaceId
    )
    return this.host.snapshots.get(snapshotWorktreeId)
  }

  isPublished(workspaceId: string, sessionId: string, expectedTabId?: string | null): boolean {
    const snapshot = this.snapshotOf(workspaceId)
    const publishedTabId = snapshot ? this.tabIdsBySession(snapshot).get(sessionId) : null
    if (!publishedTabId) {
      return false
    }
    return expectedTabId &&
      (isReopenedChatTabId(expectedTabId) || isReopenedChatTabId(publishedTabId))
      ? publishedTabId === expectedTabId
      : true
  }

  /** Whether the chat's tab is the one its workspace has active, as the window last published it. */
  isActive(workspaceId: string, sessionId: string): boolean {
    const snapshot = this.snapshotOf(workspaceId)
    return (
      !!snapshot?.activeTabId &&
      this.tabIdsBySession(snapshot).get(sessionId) === snapshot.activeTabId
    )
  }

  presentation(sessionId: string): { worktreeId: string; tabId: string } | null {
    const record = getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)
    if (
      !record ||
      record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
      this.host.tryGetHostId(record.location.workspaceId) !== LOCAL_EXECUTION_HOST_ID
    ) {
      throw new Error('Chat presentation scope is unavailable')
    }
    const snapshotWorktreeId = resolveLocalStructuredSessionSnapshotKey(
      this.host.snapshots,
      (id) => this.host.tryGetHostId(id),
      record.location.workspaceId
    )
    const snapshot = this.host.snapshots.get(snapshotWorktreeId)
    if (!snapshot) {
      return null
    }
    const tabId = this.tabIdsBySession(snapshot).get(sessionId)
    return tabId ? { worktreeId: snapshotWorktreeId, tabId } : null
  }
}
