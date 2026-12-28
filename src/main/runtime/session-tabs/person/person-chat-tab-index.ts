import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey,
  type PersonWorkspaceKey
} from '#shared/workspace/identity/person-workspace-key'

/** O(1) session-indexed view of teammate-held chat tabs (live and saved) so turn-end and sweep
 *  checks never scan unrelated workspace snapshots or re-scan unchanged saved teammate lists. */
export class PersonChatTabIndex {
  private readonly liveBySession = new Map<string, Map<PersonWorkspaceKey, symbol>>()
  private readonly liveSnapshotSessions = new WeakMap<
    RuntimeMobileSessionTabsSnapshot,
    ReadonlySet<string>
  >()
  private savedUnifiedTabs: WorkspaceSessionState['unifiedTabs'] | undefined
  private savedBySession: ReadonlyMap<string, ReadonlySet<PersonWorkspaceKey>> = new Map()

  trackLive(list: string, sessionId: string): void {
    if (!isPersonWorkspaceKey(list)) {
      return
    }
    let lists = this.liveBySession.get(sessionId)
    if (!lists) {
      lists = new Map<PersonWorkspaceKey, symbol>()
      this.liveBySession.set(sessionId, lists)
    }
    lists.set(list, Symbol())
  }

  /** Snapshot projections clone rows, and reopening a chat reuses its tab id. */
  liveView(list: string, sessionId: string): symbol | undefined {
    return isPersonWorkspaceKey(list) ? this.liveBySession.get(sessionId)?.get(list) : undefined
  }

  untrackLive(list: string, sessionId: string): void {
    if (!isPersonWorkspaceKey(list)) {
      return
    }
    const lists = this.liveBySession.get(sessionId)
    if (!lists) {
      return
    }
    lists.delete(list)
    if (lists.size === 0) {
      this.liveBySession.delete(sessionId)
    }
  }

  listsHolding(
    home: string,
    sessionId: string,
    snapshots: ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>,
    unifiedTabs: WorkspaceSessionState['unifiedTabs'] | undefined
  ): PersonWorkspaceKey[] {
    const live = this.liveBySession.get(sessionId)
    const saved = this.savedHolders(unifiedTabs).get(sessionId)
    if (!live && !saved) {
      return []
    }
    const held = new Set<PersonWorkspaceKey>()
    if (live) {
      for (const list of live.keys()) {
        if (!this.hasLiveChatTab(snapshots, list, sessionId)) {
          this.untrackLive(list, sessionId)
          continue
        }
        if (homeOfPersonWorkspace(list) === home) {
          held.add(list)
        }
      }
    }
    if (saved) {
      for (const list of saved) {
        if (homeOfPersonWorkspace(list) === home) {
          held.add(list)
        }
      }
    }
    return [...held]
  }

  heldSessionIds(
    snapshots: ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>,
    unifiedTabs: WorkspaceSessionState['unifiedTabs'] | undefined
  ): ReadonlySet<string> {
    const held = new Set<string>()
    for (const [sessionId, lists] of this.liveBySession) {
      for (const list of lists.keys()) {
        if (this.hasLiveChatTab(snapshots, list, sessionId)) {
          held.add(sessionId)
          break
        }
        this.untrackLive(list, sessionId)
      }
    }
    for (const sessionId of this.savedHolders(unifiedTabs).keys()) {
      held.add(sessionId)
    }
    return held
  }

  private hasLiveChatTab(
    snapshots: ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>,
    list: PersonWorkspaceKey,
    sessionId: string
  ): boolean {
    const snapshot = snapshots.get(list)
    if (!snapshot) {
      return false
    }
    let sessions = this.liveSnapshotSessions.get(snapshot)
    if (!sessions) {
      const ids = new Set<string>()
      for (const tab of snapshot.tabs) {
        if (tab.type === 'agent-session') {
          ids.add(tab.sessionId)
        }
      }
      this.liveSnapshotSessions.set(snapshot, ids)
      sessions = ids
    }
    return sessions.has(sessionId)
  }

  private savedHolders(
    unifiedTabs: WorkspaceSessionState['unifiedTabs'] | undefined
  ): ReadonlyMap<string, ReadonlySet<PersonWorkspaceKey>> {
    if (unifiedTabs === this.savedUnifiedTabs) {
      return this.savedBySession
    }
    this.savedUnifiedTabs = unifiedTabs
    const bySession = new Map<string, Set<PersonWorkspaceKey>>()
    if (unifiedTabs) {
      for (const [list, tabs] of Object.entries(unifiedTabs)) {
        if (!isPersonWorkspaceKey(list)) {
          continue
        }
        for (const tab of tabs) {
          if (tab.contentType === 'agent-session') {
            let lists = bySession.get(tab.entityId)
            if (!lists) {
              lists = new Set<PersonWorkspaceKey>()
              bySession.set(tab.entityId, lists)
            }
            lists.add(list)
          }
        }
      }
    }
    this.savedBySession = bySession
    return bySession
  }
}
