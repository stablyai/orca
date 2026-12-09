import type { RuntimeSyncedTab } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { isMainLayoutCacheOracleEnabled } from '../surface/layout-cache-oracle-gate'
import { verifySyncedTabReuse } from '../surface/graph-sync-cache-oracle'
import {
  buildPlainPatchedSyncedTabs,
  patchPartitionedTabsSingleWorkspace,
  patchPartitionedTabsUnordered,
  verifyPatchedTabsOracle,
  type WorkspaceTabOrderScope
} from './synced-tab-patch-partitioned'
import { WorkspacePartitionedMap } from './workspace-partitioned-map'

export type { WorkspaceTabOrderScope }

function sameLayoutNode(a: RuntimeSyncedTab['layout'], b: RuntimeSyncedTab['layout']): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.type !== b.type) {
    return false
  }
  if (a.type === 'leaf' && b.type === 'leaf') {
    return a.leafId === b.leafId
  }
  if (a.type === 'split' && b.type === 'split') {
    return (
      a.direction === b.direction &&
      a.ratio === b.ratio &&
      sameLayoutNode(a.first, b.first) &&
      sameLayoutNode(a.second, b.second)
    )
  }
  return false
}

function sameSyncedTab(a: Readonly<RuntimeSyncedTab>, b: RuntimeSyncedTab): boolean {
  if (a === b) {
    return true
  }
  return (
    a.tabId === b.tabId &&
    a.worktreeId === b.worktreeId &&
    a.title === b.title &&
    a.activeLeafId === b.activeLeafId &&
    sameLayoutNode(a.layout, b.layout)
  )
}

const immutableSyncedTabs = new WeakSet<RuntimeSyncedTab>()

/** Mark a main-published tab as immutable so `replaceTabs` can reuse its stored copy by identity. */
export function markImmutableSyncedTab(tab: RuntimeSyncedTab): RuntimeSyncedTab {
  immutableSyncedTabs.add(tab)
  return tab
}

function matchesTab(
  existing: Readonly<RuntimeSyncedTab>,
  incoming: RuntimeSyncedTab,
  copiedFrom: WeakMap<RuntimeSyncedTab, Readonly<RuntimeSyncedTab>> | undefined
): boolean {
  if (
    ORCA_LAYOUT_OWNER_IS_MAIN &&
    copiedFrom &&
    immutableSyncedTabs.has(incoming) &&
    copiedFrom.get(incoming) === existing
  ) {
    if (
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      isMainLayoutCacheOracleEnabled()
    ) {
      verifySyncedTabReuse(existing, incoming, incoming.tabId)
    }
    return true
  }
  return sameSyncedTab(existing, incoming)
}

/** Reuses unchanged tab entries and returns null when the entire tab map is unchanged. */
export function buildReplacedSyncedTabs(
  current: ReadonlyMap<string, Readonly<RuntimeSyncedTab>>,
  inputs: readonly RuntimeSyncedTab[],
  copiedFrom?: WeakMap<RuntimeSyncedTab, Readonly<RuntimeSyncedTab>>
): ReadonlyMap<string, Readonly<RuntimeSyncedTab>> | null {
  if (inputs.length === current.size) {
    let unchanged = true
    let index = 0
    for (const [tabId, existing] of current) {
      const incoming = inputs[index++]
      if (!incoming || incoming.tabId !== tabId || !matchesTab(existing, incoming, copiedFrom)) {
        unchanged = false
        break
      }
    }
    if (unchanged) {
      return null
    }
  }
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    const entries: [string, Readonly<RuntimeSyncedTab>][] = []
    for (const tab of inputs) {
      const existing = current.get(tab.tabId)
      if (existing && matchesTab(existing, tab, copiedFrom)) {
        entries.push([tab.tabId, existing])
        if (copiedFrom && immutableSyncedTabs.has(tab)) {
          copiedFrom.set(tab, existing)
        }
      } else {
        const cloned = structuredClone(tab)
        entries.push([tab.tabId, cloned])
        if (copiedFrom && immutableSyncedTabs.has(tab)) {
          copiedFrom.set(tab, cloned)
        }
      }
    }
    return WorkspacePartitionedMap.fromEntries(entries, (_id, tab) => tab.worktreeId)
  }
  const next = new Map<string, Readonly<RuntimeSyncedTab>>()
  for (const tab of inputs) {
    const existing = current.get(tab.tabId)
    if (existing && matchesTab(existing, tab, copiedFrom)) {
      next.set(tab.tabId, existing)
    } else {
      next.set(tab.tabId, structuredClone(tab))
    }
  }
  return next
}

/** Copy-on-write patch of synced tabs; copies only touched workspace buckets under main-owned layout. */
export function patchSyncedTabs(
  current: ReadonlyMap<string, Readonly<RuntimeSyncedTab>>,
  upsertTabs: readonly RuntimeSyncedTab[],
  removedTabIds: readonly string[],
  copiedFrom?: WeakMap<RuntimeSyncedTab, Readonly<RuntimeSyncedTab>>,
  canonicalTabs?: readonly RuntimeSyncedTab[] | (() => readonly RuntimeSyncedTab[]),
  workspaceScope?: WorkspaceTabOrderScope
): ReadonlyMap<string, Readonly<RuntimeSyncedTab>> | null {
  const resolveTab = (tab: RuntimeSyncedTab): Readonly<RuntimeSyncedTab> => {
    const existing = current.get(tab.tabId)
    if (existing && matchesTab(existing, tab, copiedFrom)) {
      if (ORCA_LAYOUT_OWNER_IS_MAIN && copiedFrom && immutableSyncedTabs.has(tab)) {
        copiedFrom.set(tab, existing)
      }
      return existing
    }
    const cloned = structuredClone(tab)
    if (ORCA_LAYOUT_OWNER_IS_MAIN && copiedFrom && immutableSyncedTabs.has(tab)) {
      copiedFrom.set(tab, cloned)
    }
    return cloned
  }
  const resolveCanonical = (): readonly RuntimeSyncedTab[] | undefined =>
    typeof canonicalTabs === 'function' ? canonicalTabs() : canonicalTabs

  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return buildPlainPatchedSyncedTabs(
      current,
      upsertTabs,
      removedTabIds,
      resolveTab,
      resolveCanonical()
    )
  }

  const hasOrderChange = canonicalTabs !== undefined
  const matches = (existing: Readonly<RuntimeSyncedTab>, incoming: RuntimeSyncedTab) =>
    matchesTab(existing, incoming, copiedFrom)
  if (current instanceof WorkspacePartitionedMap) {
    if (!hasOrderChange) {
      const next = patchPartitionedTabsUnordered(current, upsertTabs, removedTabIds, resolveTab)
      if (next === 'unchanged') {
        return null
      }
      if (next !== null) {
        if (
          (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
          isMainLayoutCacheOracleEnabled()
        ) {
          verifyPatchedTabsOracle(next, current, upsertTabs, removedTabIds, matches, undefined)
        }
        return next
      }
    } else if (workspaceScope && current.hasSingleBucket(workspaceScope.worktreeId)) {
      const next = patchPartitionedTabsSingleWorkspace(
        current,
        workspaceScope,
        upsertTabs,
        removedTabIds,
        resolveTab
      )
      if (next !== null) {
        if (
          (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
          isMainLayoutCacheOracleEnabled()
        ) {
          verifyPatchedTabsOracle(
            next,
            current,
            upsertTabs,
            removedTabIds,
            matches,
            resolveCanonical()
          )
        }
        return next
      }
    }
  }
  const rebuilt = buildPlainPatchedSyncedTabs(
    current,
    upsertTabs,
    removedTabIds,
    resolveTab,
    resolveCanonical()
  )
  return rebuilt ? WorkspacePartitionedMap.fromEntries(rebuilt, (_id, tab) => tab.worktreeId) : null
}

/** Owns synced tab records and immutable-tab identity caching for `TerminalIdentitySource`. */
export class TerminalTabIdentity {
  private tabRecords: ReadonlyMap<string, Readonly<RuntimeSyncedTab>> = ORCA_LAYOUT_OWNER_IS_MAIN
    ? WorkspacePartitionedMap.empty<Readonly<RuntimeSyncedTab>>()
    : new Map<string, Readonly<RuntimeSyncedTab>>()
  private readonly copiedTabs = new WeakMap<RuntimeSyncedTab, Readonly<RuntimeSyncedTab>>()

  constructor(
    private readonly onChanged: (binding?: boolean) => void,
    private readonly onStructureChanged: () => void,
    private readonly onCleared: () => void
  ) {}

  get records(): ReadonlyMap<string, Readonly<RuntimeSyncedTab>> {
    return this.tabRecords
  }

  replaceTabs = (inputs: readonly RuntimeSyncedTab[]): void => {
    const next = buildReplacedSyncedTabs(this.tabRecords, inputs, this.copiedTabs)
    if (!next) {
      return
    }
    this.tabRecords = next
    this.onStructureChanged()
    this.onChanged(false)
  }

  patchTabs = (
    upsertTabs: readonly RuntimeSyncedTab[],
    removedTabIds: readonly string[],
    canonicalTabs?: readonly RuntimeSyncedTab[] | (() => readonly RuntimeSyncedTab[]),
    workspaceScope?: WorkspaceTabOrderScope
  ): boolean => {
    if (upsertTabs.length === 0 && removedTabIds.length === 0 && !canonicalTabs) {
      return false
    }
    const next = patchSyncedTabs(
      this.tabRecords,
      upsertTabs,
      removedTabIds,
      this.copiedTabs,
      canonicalTabs,
      workspaceScope
    )
    if (!next) {
      return false
    }
    this.tabRecords = next
    this.onStructureChanged()
    this.onChanged(false)
    return true
  }

  removeTab = (id: string): boolean => {
    if (this.tabRecords instanceof WorkspacePartitionedMap) {
      const next = this.tabRecords.deleteKey(id)
      if (!next) {
        return false
      }
      this.tabRecords = next
      this.onStructureChanged()
      this.onChanged()
      return true
    }
    if (!(this.tabRecords instanceof Map)) {
      return false
    }
    const removed = this.tabRecords.delete(id)
    if (removed) {
      this.onStructureChanged()
      this.onChanged()
    }
    return removed
  }

  clearTabs = (): void => {
    if (this.tabRecords.size > 0) {
      if (this.tabRecords instanceof WorkspacePartitionedMap) {
        this.tabRecords = WorkspacePartitionedMap.empty<Readonly<RuntimeSyncedTab>>()
      } else if (this.tabRecords instanceof Map) {
        this.tabRecords.clear()
      }
      this.onStructureChanged()
      this.onChanged()
      this.onCleared()
    }
  }
}
