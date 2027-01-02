import {
  HOST_DESKTOP_SELECTION_ID,
  type ClientSessionTabSelectionStore,
  type SessionTabListName
} from './client-session-tab-selection'
import type { SessionTabsDelivery } from '../../session-tabs/publication/session-tabs-publication'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  navigationTargetsClients,
  type RuntimeNavigationTarget
} from '#shared/remote-runtime/session-graph/runtime-navigation'
import {
  activateClientSessionTabSelection,
  deriveClientSessionTabSelection,
  projectClientSessionTabSelection
} from './client-session-tab-selection-projection'
import type { MobileSessionTabSubscription } from '../../construction/mobile-session-tab-subscription'

type EmitToClient = (
  frame: RuntimeMobileSessionTabsResult,
  clientNavigationId: string,
  follows?: boolean,
  deliver?: SessionTabsDelivery
) => void

type ClientTabNavigationHost = {
  getSelections(): ClientSessionTabSelectionStore
  /** The tab list the client reads of this workspace: the host's, or a teammate's own. */
  tabListOf(clientNavigationId: string | undefined, worktreeId: string): SessionTabListName
  getListeners(): Iterable<MobileSessionTabSubscription>
  getListenersOf(worktreeId: string): MobileSessionTabSubscription[]
  createDelivery(list: SessionTabListName): SessionTabsDelivery
  emitToClient: EmitToClient
  withHolds(
    snapshot: RuntimeMobileSessionTabsResult,
    clientNavigationId: string
  ): RuntimeMobileSessionTabsResult
  readListOfClient(
    worktreeId: string,
    clientNavigationId: string
  ): Promise<RuntimeMobileSessionTabsResult>
  /** The workspace whose rows list this chat when the caller names one of its aliases. */
  resolveChatRowsKey(worktreeId: string): string
}

/** Moves the clients a tab activation is meant for to that tab, each in its own selection. */
export class ClientTabNavigation {
  constructor(private readonly host: ClientTabNavigationHost) {}

  apply(
    snapshot: RuntimeMobileSessionTabsResult,
    activeTabId: string,
    navigation: RuntimeNavigationTarget,
    clientNavigationId?: string,
    /** The caller asked for nothing itself (a host action on its behalf), so it must be told to follow. */
    callerFollows = false,
    /** Only listeners now showing this top-level tab follow; the caller always does. */
    showingTabId?: string,
    options?: { selectedAt?: number; seq?: number }
  ): RuntimeMobileSessionTabsResult {
    // The caller's own list (the host's without a caller): only its clients follow this activation.
    const list = this.host.tabListOf(clientNavigationId, snapshot.worktree)
    const deliver = this.host.createDelivery(list)
    const callerSelectedAt =
      !callerFollows && options?.selectedAt !== undefined
        ? {
            selectedAt: options.selectedAt,
            ...(options.seq !== undefined ? { seq: options.seq } : {})
          }
        : undefined
    let callerSnapshot: RuntimeMobileSessionTabsResult | null = null
    if (navigationTargetsClients(navigation)) {
      // Follow is live intent; reconnecting devices must not inherit stale navigation.
      // Showing a tab means looking at this workspace now, not having last left it there.
      const listeners =
        showingTabId === undefined
          ? [...this.host.getListeners()]
          : this.host.getListenersOf(snapshot.worktree)
      const ids = new Set(
        listeners
          .map((subscription) => subscription.clientNavigationId)
          .filter(
            (id): id is string => Boolean(id) && this.host.tabListOf(id, snapshot.worktree) === list
          )
          .filter(
            (id) =>
              showingTabId === undefined ||
              this.host.getSelections().shownTopLevelTabId(snapshot, id) === showingTabId
          )
      )
      if (clientNavigationId) {
        ids.add(clientNavigationId)
      }
      for (const id of ids) {
        const projected = this.host
          .getSelections()
          .activate(
            this.host.withHolds(snapshot, id),
            id,
            activeTabId,
            id === clientNavigationId ? callerSelectedAt : undefined
          )
        this.host.emitToClient(projected, id, true, deliver)
        if (id === clientNavigationId) {
          callerSnapshot = projected
        }
      }
    } else if (clientNavigationId) {
      // Follow-host adds the host as a target without replacing caller navigation.
      callerSnapshot = this.host
        .getSelections()
        .activate(
          this.host.withHolds(snapshot, clientNavigationId),
          clientNavigationId,
          activeTabId,
          callerSelectedAt
        )
      this.host.emitToClient(callerSnapshot, clientNavigationId, callerFollows, deliver)
    }
    if (!clientNavigationId && callerSelectedAt) {
      this.host
        .getSelections()
        .activate(snapshot, HOST_DESKTOP_SELECTION_ID, activeTabId, callerSelectedAt)
    }
    if (clientNavigationId) {
      return (
        callerSnapshot ??
        this.host
          .getSelections()
          .project(this.host.withHolds(snapshot, clientNavigationId), clientNavigationId)
      )
    }
    if (navigation === 'caller') {
      const selection = activateClientSessionTabSelection(
        snapshot,
        deriveClientSessionTabSelection(snapshot),
        activeTabId
      )
      return projectClientSessionTabSelection(snapshot, selection).snapshot
    }
    return snapshot
  }

  /** Select a newly created tab for one client; false if absent. Unlike a tap, this never wakes or respawns a pending pane. */
  async selectCreated(
    worktreeId: string,
    surface: { tabId: string; leafId: string } | { sessionId: string },
    clientNavigationId: string,
    options?: { follow?: boolean }
  ): Promise<boolean> {
    const resolvedWorktreeId =
      'sessionId' in surface ? this.host.resolveChatRowsKey(worktreeId) : worktreeId
    const snapshot = await this.host.readListOfClient(resolvedWorktreeId, clientNavigationId)
    const tab = snapshot.tabs.find((candidate) =>
      'sessionId' in surface
        ? candidate.type === 'agent-session' && candidate.sessionId === surface.sessionId
        : candidate.type === 'terminal' &&
          candidate.parentTabId === surface.tabId &&
          candidate.leafId === surface.leafId
    )
    if (!tab) {
      return false
    }
    this.apply(snapshot, tab.id, 'caller', clientNavigationId, options?.follow === true)
    return true
  }

  async reopenChat(
    worktreeId: string,
    sessionId: string,
    clientNavigationId: string
  ): Promise<boolean> {
    const resolvedWorktreeId = this.host.resolveChatRowsKey(worktreeId)
    const snapshot = this.host.withHolds(
      await this.host.readListOfClient(resolvedWorktreeId, clientNavigationId),
      clientNavigationId
    )
    const tab = snapshot.tabs.find(
      (candidate) => candidate.type === 'agent-session' && candidate.sessionId === sessionId
    )
    if (!tab) {
      return false
    }
    const projected = this.host.getSelections().reopen(snapshot, clientNavigationId, tab.id)
    if (!projected.tabs.some((candidate) => candidate.id === tab.id)) {
      return false
    }
    this.host.emitToClient(projected, clientNavigationId)
    return true
  }
}
