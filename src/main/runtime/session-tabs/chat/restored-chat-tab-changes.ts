import type { ChatDraftVerdict } from '../../../../shared/agent-conversations/agent-chat-draft-probe'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import type { ChatCloseSkipReason } from '../../../../shared/agent-conversations/agent-chat-close-result'
import { savedSessionId } from '../../agent-session/lifecycle/saved-structured-agent-session-restoration'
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

// Every spelling of the worktree: a guard that misses an alias would fail open.
function underWorktree<T>(byWorktree: Record<string, T[]> | undefined, worktreeId: string): T[] {
  return Object.entries(byWorktree ?? {}).flatMap(([key, rows]) =>
    worktreeIdsEqual(key, worktreeId) ? rows : []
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

  async probeChatCloseDraft(
    sessionId: string,
    tabIds: readonly string[]
  ): Promise<ChatDraftVerdict> {
    if (!this.notifier?.probeChatDraft) {
      // A host with no desktop (orca serve) has no composer to hold a draft; with a desktop, no window means unknown.
      return getRuntimeDesktopSurface().sendToRenderers ? 'unavailable' : 'clean'
    }
    try {
      return await this.notifier.probeChatDraft(sessionId, tabIds)
    } catch {
      return 'unavailable'
    }
  }

  /** Moves on any client selection, focus or pin, even one undone since; a close commits only against what it read. */
  readChatCloseRevision(sessionId: string, worktreeId: string): string {
    const saved = underWorktree(
      this.getWorkspaceSessionForWorktree(worktreeId)?.unifiedTabs,
      worktreeId
    ).filter((tab) => savedSessionId(tab) === sessionId)
    const focusedAt = Math.max(0, ...saved.map((tab) => tab.lastFocusedAt ?? 0))
    return `${this.clientSessionTabSelections.revision()}:${focusedAt}:${saved.some((tab) => tab.isPinned)}`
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
   *  `inPlace` selects it in its own workspace while the window stays where it is. */
  focusLaunchedChatInHostWindow(
    worktreeId: string,
    sessionId: string,
    options: FocusEditorTabOptions = { userInitiated: true }
  ): void {
    const tabId = structuredAgentSessionHostTabId(sessionId)
    this.windowNotifierFor(worktreeId)?.focusEditorTab?.(tabId, worktreeId, options)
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
