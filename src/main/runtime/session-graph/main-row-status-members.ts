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
import { MAX_LAYOUT_CACHE_ORACLE_WORKSPACES } from '../../../shared/workspace-layout/layout-cache-oracle-diff'
import { isMainLayoutCacheOracleEnabled } from '../terminal/surface/layout-cache-oracle-gate'
import { verifyMainRowStatusMembersScope } from '../terminal/surface/graph-sync-cache-oracle'

export type MainRowStatusMembersContext = {
  owned: ReadonlySet<string> | null
  snapshots: MobileSessionSnapshotsByWorktree
  tabs: ReadonlyMap<string, Readonly<RuntimeSyncedTab>>
  leaves: ReadonlyMap<string, Pick<RuntimeLeafRecord, 'paneTitle'>>
  getLeafKey: (tabId: string, leafId: string) => string
}

function buildWorktreeStatusMembers(
  worktreeId: string,
  stored: RuntimeMobileSessionTabsSnapshot,
  leaves: ReadonlyMap<string, Pick<RuntimeLeafRecord, 'paneTitle'>>,
  getLeafKey: (tabId: string, leafId: string) => string,
  rawBindings: ReadonlyMap<string, string | null>
): { members: Map<string, RendererStatusMember>; tabPtyIds: Map<string, string | null> } {
  const members = new Map<string, RendererStatusMember>()
  const tabPtyIds = new Map<string, string | null>()
  for (const tab of stored.tabs) {
    if (tab.type !== 'terminal' || !isTerminalLeafId(tab.leafId)) {
      continue
    }
    const paneKey = makePaneKey(tab.parentTabId, tab.leafId)
    const leafTitle =
      leaves.get(getLeafKey(tab.parentTabId, tab.leafId))?.paneTitle?.trim() ||
      tab.parentLayout?.titlesByLeafId?.[tab.leafId]?.trim()
    const tabPty = tab.ptyId ?? null
    tabPtyIds.set(paneKey, tabPty)
    members.set(paneKey, {
      paneKey,
      leafId: tab.leafId,
      worktreeId,
      rendererPtyId: rawBindings.has(paneKey) ? rawBindings.get(paneKey)! : tabPty,
      // What hides a Claude management title's status, as the window's rows named it.
      statusSuppressionTitle: leafTitle || (isTabWide(tab) ? tab.title : '')
    })
  }
  return { members, tabPtyIds }
}

function verifyMainRowStatusMembersAgainstFullRecompute(
  oracleEmitted: Map<string, Map<string, RendererStatusMember>>,
  oracleTabPtyIds: Map<string, Map<string, string | null>>,
  context: MainRowStatusMembersContext,
  reconciled: ReadonlySet<string>,
  rawBindings: ReadonlyMap<string, string | null>
): void {
  if (!(import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test')) {
    return
  }
  const { owned, snapshots, leaves, getLeafKey } = context
  if (!owned) {
    return
  }
  const diffs: string[] = []
  for (const worktreeId of oracleEmitted.keys()) {
    if (!owned.has(worktreeId)) {
      oracleEmitted.delete(worktreeId)
      oracleTabPtyIds.delete(worktreeId)
    } else if (!snapshots.has(worktreeId)) {
      diffs.push(`stale worktree ${JSON.stringify(worktreeId)} retained after snapshot removal`)
    }
  }
  for (const [worktreeId, stored] of snapshots) {
    if (!owned.has(worktreeId)) {
      continue
    }
    const actual = oracleEmitted.get(worktreeId)
    if (!actual) {
      diffs.push(`missing worktree ${JSON.stringify(worktreeId)}`)
      continue
    }
    const expected = buildWorktreeStatusMembers(worktreeId, stored, leaves, getLeafKey, rawBindings)
    const prevTabPtys = oracleTabPtyIds.get(worktreeId)
    for (const [paneKey, exp] of expected.members) {
      const act = actual.get(paneKey)
      if (!act) {
        diffs.push(`missing pane ${JSON.stringify(paneKey)} in ${JSON.stringify(worktreeId)}`)
        continue
      }
      const stickyBinding =
        !reconciled.has(worktreeId) &&
        !rawBindings.has(paneKey) &&
        prevTabPtys?.get(paneKey) === expected.tabPtyIds.get(paneKey)
      const expectedPty = stickyBinding ? act.rendererPtyId : exp.rendererPtyId
      if (
        act.leafId !== exp.leafId ||
        act.worktreeId !== exp.worktreeId ||
        act.rendererPtyId !== expectedPty ||
        act.statusSuppressionTitle !== exp.statusSuppressionTitle
      ) {
        diffs.push(
          `pane ${JSON.stringify(paneKey)} in ${JSON.stringify(worktreeId)} diverged: actual=${JSON.stringify(act)} expected=${JSON.stringify({ ...exp, rendererPtyId: expectedPty })}`
        )
      }
    }
    for (const paneKey of actual.keys()) {
      if (!expected.members.has(paneKey)) {
        diffs.push(`extra pane ${JSON.stringify(paneKey)} in ${JSON.stringify(worktreeId)}`)
      }
    }
  }
  verifyMainRowStatusMembersScope(diffs)
}

/** Tracks which main-owned workspaces' replica status members are current so steady syncs scan only dirty workspaces. */
export class MainRowStatusMembersCollector {
  private readonly statusMembersFrom = new Map<string, RuntimeMobileSessionTabsSnapshot>()
  /** Test/e2e-only full-recompute check state; never created in shipped builds. */
  private oracle: {
    readonly emitted: Map<string, Map<string, RendererStatusMember>>
    readonly tabPtyIds: Map<string, Map<string, string | null>>
    seeded: boolean
  } | null = null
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
    const { owned, snapshots, tabs, leaves, getLeafKey } = context
    const sameSnapshots = this.snapshots === snapshots
    const wasSeeded = this.seeded
    const nextCursor = snapshots.changeCursor
    const dirty =
      wasSeeded && sameSnapshots ? snapshots.changedWorktreesSince(this.heldCursor) : null
    this.snapshots = snapshots
    this.heldCursor = nextCursor
    if (!owned || owned.size === 0) {
      this.statusMembersFrom.clear()
      this.lastOwnership = owned
      if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
        this.oracle?.emitted.clear()
        this.oracle?.tabPtyIds.clear()
      }
      return
    }
    const boundTabIds =
      rawBindings.size > 0
        ? new Set([...rawBindings.keys()].flatMap((paneKey) => parsePaneKey(paneKey)?.tabId ?? []))
        : null
    let candidates: Iterable<string> | null = null
    if (wasSeeded && dirty !== null) {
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
        if (this.lastOwnership) {
          for (const worktreeId of this.lastOwnership) {
            if (!owned.has(worktreeId)) {
              this.statusMembersFrom.delete(worktreeId)
              if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
                this.oracle?.emitted.delete(worktreeId)
                this.oracle?.tabPtyIds.delete(worktreeId)
              }
            }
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
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      if (
        !isMainLayoutCacheOracleEnabled() ||
        snapshots.size > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
      ) {
        this.oracle = null
      } else {
        const oracle = (this.oracle ??= { emitted: new Map(), tabPtyIds: new Map(), seeded: false })
        if (!sameSnapshots || (!wasSeeded && !oracle.seeded)) {
          oracle.emitted.clear()
          oracle.tabPtyIds.clear()
          oracle.seeded = true
        } else if (!oracle.seeded && candidates === null) {
          oracle.seeded = true
        }
      }
    }
    if (candidates === null) {
      for (const worktreeId of this.statusMembersFrom.keys()) {
        if (!owned.has(worktreeId) || !snapshots.has(worktreeId)) {
          this.statusMembersFrom.delete(worktreeId)
          if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
            this.oracle?.emitted.delete(worktreeId)
            this.oracle?.tabPtyIds.delete(worktreeId)
          }
        }
      }
    }
    const worktreesToCheck = candidates ?? snapshots.keys()
    for (const worktreeId of worktreesToCheck) {
      if (!owned.has(worktreeId)) {
        this.statusMembersFrom.delete(worktreeId)
        if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
          this.oracle?.emitted.delete(worktreeId)
          this.oracle?.tabPtyIds.delete(worktreeId)
        }
        continue
      }
      const stored = snapshots.get(worktreeId)
      if (!stored) {
        this.statusMembersFrom.delete(worktreeId)
        if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
          this.oracle?.emitted.delete(worktreeId)
          this.oracle?.tabPtyIds.delete(worktreeId)
        }
        continue
      }
      const changed =
        changedMobileWorktrees.has(worktreeId) ||
        this.statusMembersFrom.get(worktreeId) !== stored ||
        (boundTabIds !== null &&
          stored.tabs.some((tab) => tab.type === 'terminal' && boundTabIds.has(tab.parentTabId)))
      if (!changed) {
        continue
      }
      this.statusMembersFrom.set(worktreeId, stored)
      reconciled.add(worktreeId)
      retained.delete(worktreeId)
      const built = buildWorktreeStatusMembers(worktreeId, stored, leaves, getLeafKey, rawBindings)
      for (const [paneKey, member] of built.members) {
        members.set(paneKey, member)
      }
      if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
        this.oracle?.emitted.set(worktreeId, built.members)
        this.oracle?.tabPtyIds.set(worktreeId, built.tabPtyIds)
      }
    }
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      if (this.oracle?.seeded) {
        verifyMainRowStatusMembersAgainstFullRecompute(
          this.oracle.emitted,
          this.oracle.tabPtyIds,
          context,
          reconciled,
          rawBindings
        )
      }
    }
  }
}
