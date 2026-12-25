import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { MainSessionTabRows } from '../layout/main-session-tab-rows'
import { windowOwns } from '../person/person-workspace-target'
import type { MobileSessionTabListeners } from '../publication/mobile-session-tab-listeners'
import type { SessionTabsPublication } from '../publication/session-tabs-publication'
import {
  collectVisibleLocalStructuredSessions,
  projectVisibleStructuredSessionTabsBatch,
  type VisibleStructuredSessionRow
} from './structured-session-recovery-tab-projection'

export type VisibleChatTabsHost = {
  readonly surfaces: Parameters<typeof projectVisibleStructuredSessionTabsBatch>[0]
  readonly listeners: MobileSessionTabListeners
  getPublication(): SessionTabsPublication
  getLocalSession(): WorkspaceSessionState | null | undefined
  savedOrderOf(worktreeId: string): MainSessionTabRows | undefined
  reopenForAllClients(tabIdsByWorktree: ReadonlyMap<string, ReadonlySet<string>>): void
  hasAuthoritativeWindow(): boolean
  /** Whether the window's last accepted frame of this workspace lacks one of these tabs. */
  windowMissesTab(worktreeId: string, tabIds: readonly string[]): boolean
}

/** Lists the chats this host shows, for saved chats restored at startup and those recovered later. */
export class VisibleChatTabs {
  constructor(private readonly host: VisibleChatTabsHost) {}

  projectRows(rows: Iterable<VisibleStructuredSessionRow>, repair = false) {
    return projectVisibleStructuredSessionTabsBatch(this.host.surfaces, rows, {
      getLocalSession: () => this.host.getLocalSession(),
      fallbackSavedOrder: (id) => this.host.savedOrderOf(id),
      reopenClosedTabs: (ids) => this.host.reopenForAllClients(ids),
      shouldRepair: repair
        ? (id, tabIds) =>
            windowOwns(id) &&
            this.host.hasAuthoritativeWindow() &&
            this.host.listeners
              .select(id)
              .some((s) => s.scope === 'agent-sessions' && s.clientKind !== 'mobile') &&
            this.host.windowMissesTab(id, tabIds)
        : undefined
    })
  }

  publish(sessionIds: Iterable<string>): void {
    const { changedWorktrees, repairedWorktrees } = this.projectRows(
      collectVisibleLocalStructuredSessions(sessionIds),
      true
    )
    this.host.getPublication().publishWorktrees(changedWorktrees)
    this.host.getPublication().publishWorktrees(repairedWorktrees, 'reconciliation', true)
  }
}
