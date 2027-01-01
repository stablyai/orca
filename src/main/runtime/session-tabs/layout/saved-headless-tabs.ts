import type {
  RuntimeMobileSessionTabGroup,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeMobileSessionAgentTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { agentSessionRowId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { TerminalLayoutSnapshot } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { cloneTerminalLayoutSnapshot } from '../../terminal/surface/mobile-session-layout-projection'
import { savedTabGroupsFromLive } from './headless-chat-tab-group-ids'
import { paneLayoutEditIsNoOp, type HeadlessPaneLayoutEdit } from './headless-pane-layout-edit'

type SavedHeadlessTabsHost = {
  getSession(worktreeId: string): WorkspaceSessionState | null | undefined
  setWorkspaceSessionForWorktree(worktreeId: string, session: WorkspaceSessionState): void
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

  // Merge only client geometry/titles; PTY bindings and active leaf remain host-owned. Layouts are keyed by tab, independent of worktree.
  setPaneLayout(
    worktreeId: string,
    args: HeadlessPaneLayoutEdit
  ): TerminalLayoutSnapshot | undefined {
    const session = this.host.getSession(worktreeId)
    const existing = session?.terminalLayoutsByTabId?.[args.tabId]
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
    this.host.setWorkspaceSessionForWorktree(worktreeId, candidate)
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
    if (!session) {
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
    this.host.setWorkspaceSessionForWorktree(worktreeId, {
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

  setActiveChat(worktreeId: string, tab: RuntimeMobileSessionAgentTab): void {
    this.updateSession(worktreeId, (session) => {
      const saved = session.unifiedTabs?.[worktreeId]?.find(
        (entry) =>
          entry.contentType === 'agent-session' &&
          entry.entityId === tab.sessionId &&
          agentSessionRowId(entry.entityId, entry.id) === tab.id
      )
      const groups = session.tabGroups?.[worktreeId]
      if (!saved || !groups) {
        return null
      }
      const owner = groups.find((group) => group.tabOrder.includes(saved.id))
      if (
        !owner ||
        (owner.activeTabId === saved.id &&
          session.activeGroupIdByWorktree?.[worktreeId] === owner.id)
      ) {
        return null
      }
      return {
        ...session,
        activeGroupIdByWorktree: { ...session.activeGroupIdByWorktree, [worktreeId]: owner.id },
        tabGroups: {
          ...session.tabGroups,
          [worktreeId]: groups.map((group) =>
            group === owner ? { ...group, activeTabId: saved.id } : group
          )
        }
      }
    })
  }

  setActiveTerminal(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab,
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): void {
    this.updateSession(worktreeId, (session) => {
      const existingLayout = session.terminalLayoutsByTabId?.[tab.parentTabId]
      const nextLayouts = existingLayout
        ? {
            ...session.terminalLayoutsByTabId,
            [tab.parentTabId]: {
              ...cloneTerminalLayoutSnapshot(existingLayout),
              activeLeafId: tab.leafId
            }
          }
        : session.terminalLayoutsByTabId
      return {
        ...session,
        activeTabId: tab.parentTabId,
        activeTabIdByWorktree: {
          ...session.activeTabIdByWorktree,
          [worktreeId]: tab.parentTabId
        },
        ...(session.tabGroups?.[worktreeId]
          ? {
              tabGroups: {
                ...session.tabGroups,
                [worktreeId]: session.tabGroups[worktreeId].map((group) =>
                  group.id === snapshot.activeGroupId
                    ? { ...group, activeTabId: tab.parentTabId }
                    : group
                )
              }
            }
          : {}),
        ...(snapshot.activeGroupId
          ? {
              activeGroupIdByWorktree: {
                ...session.activeGroupIdByWorktree,
                [worktreeId]: snapshot.activeGroupId
              }
            }
          : {}),
        terminalLayoutsByTabId: nextLayouts
      }
    })
  }

  private updateSession(
    worktreeId: string,
    update: (session: WorkspaceSessionState) => WorkspaceSessionState | null
  ): void {
    const session = this.host.getSession(worktreeId)
    if (!session) {
      return
    }
    const next = update(session)
    if (next) {
      this.host.setWorkspaceSessionForWorktree(worktreeId, next)
    }
  }
}
