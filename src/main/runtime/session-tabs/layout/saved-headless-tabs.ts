import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimeMobileSessionTabGroup } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TerminalLayoutSnapshot } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { cloneTerminalLayoutSnapshot } from '../../terminal/surface/mobile-session-layout-projection'
import { savedTabGroupsFromLive } from './headless-chat-tab-group-ids'
import { paneLayoutEditIsNoOp, type HeadlessPaneLayoutEdit } from './headless-pane-layout-edit'

export type SavedHeadlessTabsHost = {
  getSession(worktreeId: string): WorkspaceSessionState | null | undefined
  setSession(worktreeId: string, session: WorkspaceSessionState): void
  canSave(): boolean
  savedIdOfBrowserTab(worktreeId: string, pageId: string): string
}

/** Tab edits written to the saved workspace session, so a host with no window rebuilds them. */
export class SavedHeadlessTabs {
  constructor(private readonly host: SavedHeadlessTabsHost) {}

  // Persist a manual terminal rename so a headless rebuild keeps the title
  // instead of reverting to the generated/default one.
  setTitle(worktreeId: string, tabId: string, title: string | null): void {
    this.updateSession(worktreeId, (session) => {
      const tabs = session.tabsByWorktree[worktreeId]
      if (!tabs?.some((tab) => tab.id === tabId)) {
        return null
      }
      return {
        ...session,
        tabsByWorktree: {
          ...session.tabsByWorktree,
          [worktreeId]: tabs.map((tab) => (tab.id === tabId ? { ...tab, customTitle: title } : tab))
        }
      }
    })
  }

  /** What `title` reads once a manual name is cleared; readers that predate `customTitle` show it. */
  titleWithoutCustomName(worktreeId: string, tabId: string): string {
    const tab = this.host
      .getSession(worktreeId)
      ?.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
    return (
      tab?.generatedTitle?.trim() || tab?.title?.trim() || tab?.defaultTitle?.trim() || 'Terminal'
    )
  }

  setProps(
    worktreeId: string,
    tabId: string,
    props: { color?: string | null; isPinned?: boolean; viewMode?: 'terminal' | 'chat' }
  ): void {
    const session = this.host.getSession(worktreeId)
    if (!session || !this.host.canSave()) {
      return
    }
    const tabs = session.tabsByWorktree[worktreeId]
    const nextSession: WorkspaceSessionState = { ...session }
    let changed = false
    if (tabs?.some((tab) => tab.id === tabId)) {
      changed = true
      nextSession.tabsByWorktree = {
        ...session.tabsByWorktree,
        [worktreeId]: tabs.map((tab) =>
          tab.id === tabId
            ? {
                ...tab,
                ...(props.color !== undefined ? { color: props.color } : {}),
                ...(props.isPinned !== undefined ? { isPinned: props.isPinned } : {}),
                ...(props.viewMode !== undefined ? { viewMode: props.viewMode } : {})
              }
            : tab
        )
      }
    }

    const unifiedTabs = session.unifiedTabs?.[worktreeId]
    // A browser row is named by its page; a window keys the tab's props by the saved tab.
    const unifiedId = this.host.savedIdOfBrowserTab(worktreeId, tabId)
    if (unifiedTabs?.some((tab) => tab.id === unifiedId || tab.entityId === unifiedId)) {
      changed = true
      nextSession.unifiedTabs = {
        ...session.unifiedTabs,
        [worktreeId]: unifiedTabs.map((tab) =>
          tab.id === unifiedId || tab.entityId === unifiedId
            ? {
                ...tab,
                ...(props.color !== undefined ? { color: props.color } : {}),
                ...(props.isPinned !== undefined ? { isPinned: props.isPinned } : {})
              }
            : tab
        )
      }
    }

    if (!changed) {
      return
    }
    this.host.setSession(worktreeId, nextSession)
  }

  // Merge only client geometry/titles; PTY bindings and active leaf remain host-owned. Layouts are keyed by tab, independent of worktree.
  setPaneLayout(
    worktreeId: string,
    args: HeadlessPaneLayoutEdit
  ): TerminalLayoutSnapshot | undefined {
    const session = this.host.getSession(worktreeId)
    const existing =
      session && this.host.canSave() ? session.terminalLayoutsByTabId?.[args.tabId] : undefined
    if (!session || !existing || paneLayoutEditIsNoOp(existing, args)) {
      return existing
    }
    const candidate = {
      ...session,
      terminalLayoutsByTabId: {
        ...session.terminalLayoutsByTabId,
        [args.tabId]: {
          ...cloneTerminalLayoutSnapshot(existing),
          root: args.root ?? existing.root,
          expandedLeafId: args.expandedLeafId,
          ...(args.chatLeafId !== undefined ? { chatLeafId: args.chatLeafId ?? undefined } : {}),
          ...(args.titlesByLeafId ? { titlesByLeafId: args.titlesByLeafId } : {})
        }
      }
    }
    this.host.setSession(worktreeId, candidate)
    // Publish the persisted rebase: stale membership may be rejected while metadata is accepted.
    return (
      this.host.getSession(worktreeId)?.terminalLayoutsByTabId[args.tabId] ??
      candidate.terminalLayoutsByTabId[args.tabId]
    )
  }

  // Persist headless groups across rebuilds; obsolete when group moves become layout commands.
  setGroups(
    worktreeId: string,
    groups: readonly RuntimeMobileSessionTabGroup[],
    layout: TabGroupLayoutNode | null | undefined
  ): void {
    const session = this.host.getSession(worktreeId)
    if (!session || !this.host.canSave()) {
      return
    }
    const entries = session.unifiedTabs?.[worktreeId]
    const savedGroups = savedTabGroupsFromLive(worktreeId, groups, entries)
    const groupIdByTabId = new Map(
      savedGroups.flatMap((group) => group.tabOrder.map((tabId) => [tabId, group.id] as const))
    )
    const sortOrderByTabId = new Map(
      savedGroups.flatMap((group) => group.tabOrder.map((tabId, index) => [tabId, index] as const))
    )
    // The Store orders the rows by these groups on write.
    this.host.setSession(worktreeId, {
      ...session,
      ...(entries
        ? {
            unifiedTabs: {
              ...session.unifiedTabs,
              [worktreeId]: entries.map((entry) => ({
                ...entry,
                groupId: groupIdByTabId.get(entry.id) ?? entry.groupId,
                sortOrder: sortOrderByTabId.get(entry.id) ?? entry.sortOrder
              }))
            }
          }
        : {}),
      tabGroups: {
        ...session.tabGroups,
        [worktreeId]: savedGroups
      },
      ...(layout ? { tabGroupLayouts: { ...session.tabGroupLayouts, [worktreeId]: layout } } : {})
    })
  }

  private updateSession(
    worktreeId: string,
    update: (session: WorkspaceSessionState) => WorkspaceSessionState | null
  ): void {
    const session = this.host.getSession(worktreeId)
    if (!session || !this.host.canSave()) {
      return
    }
    const next = update(session)
    if (next) {
      this.host.setSession(worktreeId, next)
    }
  }
}
