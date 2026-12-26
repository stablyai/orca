import type { TabListRef } from '../../../bots/team-share/teammate-rules'
import { createMobileSessionTabsAgentStatusHeartbeat } from '../../session-lifecycle/publication/mobile-session-tabs-agent-status-heartbeat'
import { tabListOfPty } from '../person/person-workspace-target'
import { touchMobileSessionStatus } from '../restoration/mobile-session-status-touch'
import type { HeldTabLists } from './held-tab-lists'
import type { MobileSessionTabListeners } from './mobile-session-tab-listeners'
import type { SessionTabListsDeps } from './session-tab-lists-contract'
import type { SessionTabsPublication } from './session-tabs-publication'
import type { TabListAnnouncements } from './tab-list-announcements'

export type TabListTouch = {
  immediate?: boolean
  statusPaneKeys?: readonly string[]
  terminalOnly?: boolean
}

type TouchedTabLists = {
  readonly lists: HeldTabLists
  readonly listeners: MobileSessionTabListeners
  readonly publication: SessionTabsPublication
  readonly announcements: TabListAnnouncements
}

/** Tab lists whose rows did not change but read differently: a title, a status, a process. */
export class TabListTouches {
  readonly statusHeartbeat = createMobileSessionTabsAgentStatusHeartbeat(
    (ptyId) => this.tabs.lists.byWorkspace.worktreeIdsForPty(ptyId),
    // Agent status is shown in the host's list alone (`scheduleStatusHeartbeat`).
    (worktreeId) => this.touch({ workspaceId: worktreeId, holder: undefined })
  )

  constructor(
    private readonly deps: Pick<SessionTabListsDeps, 'layout'>,
    private readonly tabs: TouchedTabLists
  ) {}

  /** The one touch for a tab list that reads differently. A teammate's own list redraws alone; the
   *  host's bumps snapshotVersion before emitting (coalesced and owed until a client frame unless
   *  immediate), and clients discard re-emits at the same version. */
  touch(list: TabListRef, options: TabListTouch = {}): void {
    const { lists, listeners, publication, announcements } = this.tabs
    const worktreeId = tabListOfPty({ worktreeId: list.workspaceId, holder: list.holder })
    const snapshot = lists.byWorkspace.get(worktreeId)
    if (!snapshot) {
      return
    }
    if (!options.immediate && snapshot.worktree === worktreeId) {
      touchMobileSessionStatus(worktreeId, this.isHeard(options), {
        heartbeat: this.statusHeartbeat,
        snapshots: lists.byWorkspace,
        schedule: (id) => publication.schedule(id)
      })
      return
    }
    if (options.terminalOnly && !listeners.hearTerminalStatus()) {
      lists.byWorkspace.oweUnpublishedVersion(worktreeId)
      return
    }
    this.statusHeartbeat.observeWorktreeRefresh(worktreeId)
    lists.bumpVersion(worktreeId, snapshot)
    if (options.immediate) {
      // Emit structural exits immediately; coalesce ready flips with spawn graph updates.
      announcements.changed(worktreeId)
      return
    }
    // Coalesce spinner-driven title/status bursts instead of broadcasting every version.
    publication.schedule(worktreeId)
  }

  touchForPty(ptyId: string, options: Pick<TabListTouch, 'immediate'> = {}): void {
    // All visible title/foreground/bind updates pass here; apply phone pane-title rules consistently.
    this.deps.layout.markPaneLiveTitlesDirty(ptyId)
    // Copy: a touch can re-store a snapshot and rewrite this PTY's index entry.
    for (const worktreeId of Array.from(this.tabs.lists.byWorkspace.worktreeIdsForPty(ptyId))) {
      this.touch({ workspaceId: worktreeId, holder: undefined }, { ...options, terminalOnly: true })
    }
  }

  /** Agent status reads stale on a timer, so the host's list refreshes while a hook is alive. A
   *  teammate's terminal row shows no agent status: their list has nothing to refresh. */
  scheduleStatusHeartbeat(list: TabListRef, paneKey?: string): void {
    const { listeners } = this.tabs
    const heard = paneKey === undefined ? listeners.size > 0 : listeners.hearPaneStatus(paneKey)
    if (!list.holder && heard) {
      this.statusHeartbeat.scheduleWorktreeHeartbeat(list.workspaceId)
    }
  }

  /** Whether any listener would read what this touch changes. */
  private isHeard({ terminalOnly, statusPaneKeys }: TabListTouch): boolean {
    const { listeners } = this.tabs
    if (terminalOnly) {
      return listeners.hearTerminalStatus()
    }
    if (statusPaneKeys) {
      return statusPaneKeys.some((paneKey) => listeners.hearPaneStatus(paneKey))
    }
    return listeners.size > 0
  }
}
