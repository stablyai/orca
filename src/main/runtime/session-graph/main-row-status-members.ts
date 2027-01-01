import type { RendererStatusMember } from './renderer-status-replica'
import {
  isTerminalLeafId,
  makePaneKey,
  parsePaneKey
} from '#shared/workspace-layout/stable-pane-id'
import {
  hasValidMobileTerminalTabIdentity,
  warnInvalidMobileTerminalTab
} from '../session-lifecycle/projection/mobile-terminal-tab-pane-key'
import { isTabWide } from '../session-tabs/layout/main-session-tab-rows'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSyncedTab
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import type { MobileSessionSnapshotsByWorktree } from '../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { MAX_LAYOUT_CACHE_ORACLE_WORKSPACES } from '#shared/workspace-layout/layout-cache-oracle-diff'
import { isMainLayoutCacheOracleEnabled } from '../../persistence/terminal-topology/layout-cache-oracle-gate'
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
    if (!hasValidMobileTerminalTabIdentity(tab)) {
      warnInvalidMobileTerminalTab('session-graph', worktreeId, tab)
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

/** The workspaces whose members may have changed, or null when a bound tab's workspace is unknown. */
function findCandidates(
  changed: readonly ReadonlySet<string>[],
  boundTabIds: ReadonlySet<string>,
  tabs: MainRowStatusMembersContext['tabs'],
  boundWorktrees: ReadonlySet<string> | undefined
): ReadonlySet<string> | null {
  const candidates = new Set([...changed, boundWorktrees ?? []].flatMap((ids) => [...ids]))
  for (const tabId of boundTabIds) {
    const worktreeId = tabs.get(tabId)?.worktreeId
    if (worktreeId) {
      candidates.add(worktreeId)
    } else if (!boundWorktrees) {
      return null
    }
  }
  return candidates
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

  private forget(worktreeId: string): void {
    this.statusMembersFrom.delete(worktreeId)
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      this.oracle?.emitted.delete(worktreeId)
      this.oracle?.tabPtyIds.delete(worktreeId)
    }
  }

  private forgetAll(): void {
    this.statusMembersFrom.clear()
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      this.oracle?.emitted.clear()
      this.oracle?.tabPtyIds.clear()
    }
  }

  private forgetRemoved(snapshots: MobileSessionSnapshotsByWorktree): void {
    for (const worktreeId of this.statusMembersFrom.keys()) {
      if (!snapshots.has(worktreeId)) {
        this.forget(worktreeId)
      }
    }
  }

  /** Forgets the workspaces main no longer owns and returns the ones it owns since the last sync. */
  private updateOwnership(owned: ReadonlySet<string>): ReadonlySet<string> {
    const previous = this.lastOwnership ?? new Set<string>()
    this.lastOwnership = owned
    if (previous === owned) {
      return new Set()
    }
    for (const worktreeId of previous) {
      if (!owned.has(worktreeId)) {
        this.forget(worktreeId)
      }
    }
    return new Set([...owned].filter((worktreeId) => !previous.has(worktreeId)))
  }

  /** The check starts at the first sync that visits every workspace. */
  private prepareOracle(
    snapshots: MobileSessionSnapshotsByWorktree,
    snapshotsReplaced: boolean,
    visitsAll: boolean
  ): void {
    // Why a positive `if`: after an early return the bundler keeps the check's imports in shipped builds.
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      if (
        !isMainLayoutCacheOracleEnabled() ||
        snapshots.size > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
      ) {
        this.oracle = null
        return
      }
      const oracle = (this.oracle ??= { emitted: new Map(), tabPtyIds: new Map(), seeded: false })
      if (snapshotsReplaced) {
        oracle.emitted.clear()
        oracle.tabPtyIds.clear()
      }
      oracle.seeded ||= visitsAll
    }
  }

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
    const dirty =
      this.seeded && sameSnapshots ? snapshots.changedWorktreesSince(this.heldCursor) : null
    this.snapshots = snapshots
    this.heldCursor = snapshots.changeCursor
    if (!owned || owned.size === 0) {
      this.lastOwnership = owned
      this.forgetAll()
      return
    }

    const newlyOwned = this.updateOwnership(owned)
    const boundTabIds = new Set(
      [...rawBindings.keys()].flatMap((paneKey) => parsePaneKey(paneKey)?.tabId ?? [])
    )
    const candidates =
      dirty &&
      findCandidates([changedMobileWorktrees, dirty, newlyOwned], boundTabIds, tabs, boundWorktrees)
    this.seeded = true
    this.prepareOracle(snapshots, !sameSnapshots, candidates === null)
    if (candidates === null) {
      this.forgetRemoved(snapshots)
    }

    for (const worktreeId of candidates ?? snapshots.keys()) {
      const stored = owned.has(worktreeId) ? snapshots.get(worktreeId) : undefined
      if (!stored) {
        this.forget(worktreeId)
        continue
      }
      const changed =
        changedMobileWorktrees.has(worktreeId) ||
        this.statusMembersFrom.get(worktreeId) !== stored ||
        stored.tabs.some((tab) => tab.type === 'terminal' && boundTabIds.has(tab.parentTabId))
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
    if (
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      this.oracle?.seeded
    ) {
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
