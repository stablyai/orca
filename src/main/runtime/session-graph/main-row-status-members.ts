import type { RendererStatusMember } from './renderer-status-replica'
import {
  isTerminalLeafId,
  makePaneKey,
  parsePaneKey
} from '../../../shared/workspace-layout/stable-pane-id'
import { isTabWide } from '../session-tabs/layout/main-session-tab-rows'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSyncedTab
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import type { MobileSessionSnapshotsByWorktree } from '../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { MAX_LAYOUT_CACHE_ORACLE_WORKSPACES } from '../../../shared/workspace-layout/layout-cache-oracle-diff'
import { isMainLayoutCacheOracleEnabled } from '../terminal/surface/layout-cache-oracle-gate'
import { verifyMainRowStatusMembersScope } from '../terminal/surface/graph-sync-cache-oracle'

export type MainRowStatusMembersContext = {
  owned: ReadonlySet<string> | null
  snapshots: MobileSessionSnapshotsByWorktree
  tabs: ReadonlyMap<string, Readonly<RuntimeSyncedTab>>
  leaves: ReadonlyMap<string, RuntimeLeafRecord>
  getLeafKey: (tabId: string, leafId: string) => string
}

/** Tracks which main-owned workspaces' replica status members are current so steady syncs scan only dirty workspaces. */
export class MainRowStatusMembersCollector {
  private readonly statusMembersFrom = new Map<string, RuntimeMobileSessionTabsSnapshot['tabs']>()
  private snapshots: MobileSessionSnapshotsByWorktree | null = null
  private heldCursor = -1
  private seeded = false
  private lastOwnership: ReadonlySet<string> | null = null

  collect(
    context: MainRowStatusMembersContext,
    members: Map<string, RendererStatusMember>,
    reconciled: Set<string>,
    retained: Set<string>,
    rawBindings: ReadonlyMap<string, string | null>,
    changedMobileWorktrees: ReadonlySet<string>,
    boundWorktrees?: ReadonlySet<string>
  ): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    const { owned, snapshots, tabs, leaves, getLeafKey } = context
    const nextCursor = snapshots.changeCursor
    const dirty =
      this.seeded && this.snapshots === snapshots
        ? snapshots.changedWorktreesSince(this.heldCursor)
        : null
    this.snapshots = snapshots
    this.heldCursor = nextCursor
    if (!owned || owned.size === 0) {
      this.lastOwnership = owned
      return
    }
    const boundTabIds =
      rawBindings.size > 0
        ? new Set([...rawBindings.keys()].flatMap((paneKey) => parsePaneKey(paneKey)?.tabId ?? []))
        : null
    let candidates: Iterable<string> | null = null
    if (this.seeded && dirty !== null) {
      let allBoundWorktreesKnown = true
      const scoped = new Set<string>()
      for (const worktreeId of changedMobileWorktrees) {
        scoped.add(worktreeId)
      }
      for (const worktreeId of dirty) {
        scoped.add(worktreeId)
      }
      if (this.lastOwnership !== owned) {
        for (const worktreeId of owned) {
          if (!this.lastOwnership?.has(worktreeId)) {
            scoped.add(worktreeId)
          }
        }
      }
      if (boundTabIds) {
        if (boundWorktrees) {
          for (const worktreeId of boundWorktrees) {
            scoped.add(worktreeId)
          }
        }
        for (const tabId of boundTabIds) {
          const worktreeId = tabs.get(tabId)?.worktreeId
          if (worktreeId) {
            scoped.add(worktreeId)
          } else if (!boundWorktrees) {
            allBoundWorktreesKnown = false
            break
          }
        }
      }
      if (allBoundWorktreesKnown) {
        candidates = scoped
      }
    }
    this.seeded = true
    this.lastOwnership = owned
    const visited =
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      candidates !== null &&
      isMainLayoutCacheOracleEnabled() &&
      snapshots.size <= MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
        ? new Set<string>()
        : null
    const worktreesToCheck = candidates ?? snapshots.keys()
    for (const worktreeId of worktreesToCheck) {
      if (!owned.has(worktreeId)) {
        continue
      }
      const stored = snapshots.get(worktreeId)
      if (!stored) {
        this.statusMembersFrom.delete(worktreeId)
        continue
      }
      visited?.add(worktreeId)
      const changed =
        changedMobileWorktrees.has(worktreeId) ||
        this.statusMembersFrom.get(worktreeId) !== stored.tabs ||
        (boundTabIds !== null &&
          stored.tabs.some((tab) => tab.type === 'terminal' && boundTabIds.has(tab.parentTabId)))
      if (!changed) {
        continue
      }
      this.statusMembersFrom.set(worktreeId, stored.tabs)
      reconciled.add(worktreeId)
      retained.delete(worktreeId)
      for (const tab of stored.tabs) {
        if (tab.type !== 'terminal' || !isTerminalLeafId(tab.leafId)) {
          continue
        }
        const paneKey = makePaneKey(tab.parentTabId, tab.leafId)
        const leafTitle =
          leaves.get(getLeafKey(tab.parentTabId, tab.leafId))?.paneTitle?.trim() ||
          tab.parentLayout?.titlesByLeafId?.[tab.leafId]?.trim()
        members.set(paneKey, {
          paneKey,
          leafId: tab.leafId,
          worktreeId,
          rendererPtyId: rawBindings.has(paneKey) ? rawBindings.get(paneKey)! : (tab.ptyId ?? null),
          // What hides a Claude management title's status, as the window's rows named it.
          statusSuppressionTitle: leafTitle || (isTabWide(tab) ? tab.title : '')
        })
      }
    }
    if ((import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') && visited) {
      const missed: string[] = []
      for (const [worktreeId, stored] of snapshots) {
        if (!owned.has(worktreeId) || visited.has(worktreeId)) {
          continue
        }
        const wouldChange =
          changedMobileWorktrees.has(worktreeId) ||
          this.statusMembersFrom.get(worktreeId) !== stored.tabs ||
          (boundTabIds !== null &&
            stored.tabs.some((tab) => tab.type === 'terminal' && boundTabIds.has(tab.parentTabId)))
        if (wouldChange) {
          missed.push(worktreeId)
        }
      }
      verifyMainRowStatusMembersScope(missed)
    }
  }
}
