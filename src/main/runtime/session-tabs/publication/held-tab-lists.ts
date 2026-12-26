import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { ScopedTitleAuthorityObserver } from '../../construction/runtime-session-state-types'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import { preserveTerminalRetirementProofs } from '../../terminal/surface/mobile-session-terminal-retirement-proof'
import { reconcileChatTabIdentities } from '../chat/agent-session-tab-identity'
import { placeBotHomeInSnapshot, tabListHomeSessionId } from '../chat/bot-home-snapshot'
import type { MainSessionTabRows } from '../layout/main-session-tab-rows'
import { windowOwns } from '../person/person-workspace-target'
import { withOwnSurfacesOnly } from '../person/teammate-workspace-surfaces'
import {
  recordClosedTerminalTabs,
  recordLastTerminalTabs
} from '../terminal-retirement/closed-terminal-tab-records'
import {
  headlessMobileSnapshotContentUnchanged,
  mobileSnapshotIdentityUnchanged
} from './mobile-session-snapshot-equality'
import { stampMobileSnapshotVersion } from './mobile-session-snapshot-version'
import { MobileSessionSnapshotsByWorktree } from './mobile-session-snapshots-by-worktree'
import type { SessionTabListsDeps } from './session-tab-lists-contract'

type TabListWatchers = {
  /** Hears of a write during a graph install, while the titles still belong to who had them before. */
  titleAuthority(): ScopedTitleAuthorityObserver | null
  stored(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void
}

/** The tab list main holds for each workspace, and the only way to write one. */
export class HeldTabLists {
  readonly byWorkspace = new MobileSessionSnapshotsByWorktree()

  constructor(
    private readonly deps: Pick<
      SessionTabListsDeps,
      'window' | 'host' | 'records' | 'ptyHost' | 'sessions'
    >,
    private readonly watchers: TabListWatchers
  ) {}

  store(
    worktreeId: string,
    incoming: RuntimeMobileSessionTabsSnapshot,
    projectedOrder?: MainSessionTabRows
  ): RuntimeMobileSessionTabsSnapshot {
    this.watchers.titleAuthority()?.record(worktreeId)
    const existing = this.byWorkspace.get(worktreeId)
    const placed = this.placeHome(worktreeId, reconcileChatTabIdentities(incoming, existing))
    const ordered =
      startedMainTerminalSurfaces(this.deps.host.service)?.withMainOrder(placed, projectedOrder) ??
      placed
    // Main-order-only rebuilds are no-ops unless occupant/publication/retirement evidence changed.
    if (
      existing &&
      mobileSnapshotIdentityUnchanged(existing, placed) &&
      headlessMobileSnapshotContentUnchanged(existing, ordered) &&
      !headlessMobileSnapshotContentUnchanged(placed, ordered)
    ) {
      this.watchers.stored(worktreeId, existing)
      return existing
    }
    const stamped = stampMobileSnapshotVersion(
      this.withTerminalHistory(worktreeId, ordered, existing),
      existing
    )
    this.byWorkspace.set(worktreeId, stamped)
    this.watchers.stored(worktreeId, stamped)
    return stamped
  }

  /** Version-only bump for an already-stored snapshot without re-projecting main order or retirement proofs. */
  bumpVersion(
    worktreeId: string,
    stored: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsSnapshot {
    const bumped = { ...stored, snapshotVersion: stored.snapshotVersion + 1 }
    this.byWorkspace.set(worktreeId, bumped)
    return bumped
  }

  /** Pays a deferred status bump before a stored snapshot is projected: at most one store per owed bump. */
  settleOwedVersion(snapshot: RuntimeMobileSessionTabsSnapshot): RuntimeMobileSessionTabsSnapshot {
    const worktreeId = snapshot.worktree
    if (this.byWorkspace.get(worktreeId) !== snapshot) {
      return snapshot
    }
    return (
      this.byWorkspace.payOwedVersion(worktreeId, () => this.bumpVersion(worktreeId, snapshot)) ??
      snapshot
    )
  }

  /** Only a windowless host places Home; an attached window's own placer already did, and main-owned
   *  layouts are not yet covered. A teammate's own workspace has no window placer and places its reader's Home. */
  private placeHome(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsSnapshot {
    const { host, window } = this.deps
    if (
      startedMainTerminalSurfaces(host.service) !== null ||
      (windowOwns(worktreeId) && window.hasAuthoritativeWindow())
    ) {
      return snapshot
    }
    const homeSessionId = tabListHomeSessionId(host.store, worktreeId)
    if (!homeSessionId) {
      return snapshot
    }
    const homeTabId = getStructuredAgentSessionHost()?.tabs.getSessionTabId(homeSessionId) ?? null
    return placeBotHomeInSnapshot(snapshot, homeSessionId, homeTabId)
  }

  /** Drops what belongs to another list, and carries what this list remembers of its closed terminals. */
  private withTerminalHistory(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    existing: RuntimeMobileSessionTabsSnapshot | undefined
  ): RuntimeMobileSessionTabsSnapshot {
    const { host, records, ptyHost, sessions } = this.deps
    const own = withOwnSurfacesOnly(snapshot, records.ptysById, host.service)
    const proven = preserveTerminalRetirementProofs(own, existing)
    return recordClosedTerminalTabs(recordLastTerminalTabs(proven, existing), existing, {
      session: () => sessions.getWorkspaceSessionForWorktree(worktreeId),
      ptyExited: (ptyId) => ptyHost.getPtyLivenessVerdict(ptyId)?.status === 'exited'
    })
  }
}
