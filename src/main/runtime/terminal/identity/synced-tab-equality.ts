import type { RuntimeSyncedTab } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { isMainLayoutCacheOracleEnabled } from '../surface/layout-cache-oracle-gate'
import { verifySyncedTabReuse } from '../surface/graph-sync-cache-oracle'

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
): Map<string, Readonly<RuntimeSyncedTab>> | null {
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
  const next = new Map<string, Readonly<RuntimeSyncedTab>>()
  for (const tab of inputs) {
    const existing = current.get(tab.tabId)
    if (existing && matchesTab(existing, tab, copiedFrom)) {
      next.set(tab.tabId, existing)
      if (ORCA_LAYOUT_OWNER_IS_MAIN && copiedFrom && immutableSyncedTabs.has(tab)) {
        copiedFrom.set(tab, existing)
      }
    } else {
      const cloned = structuredClone(tab)
      next.set(tab.tabId, cloned)
      if (ORCA_LAYOUT_OWNER_IS_MAIN && copiedFrom && immutableSyncedTabs.has(tab)) {
        copiedFrom.set(tab, cloned)
      }
    }
  }
  return next
}

/** Copy-on-write patch of synced tabs, rebuilding in canonical order when tabs were added or reordered. */
export function patchSyncedTabs(
  current: ReadonlyMap<string, Readonly<RuntimeSyncedTab>>,
  upsertTabs: readonly RuntimeSyncedTab[],
  removedTabIds: readonly string[],
  copiedFrom?: WeakMap<RuntimeSyncedTab, Readonly<RuntimeSyncedTab>>,
  canonicalTabs?: readonly RuntimeSyncedTab[]
): Map<string, Readonly<RuntimeSyncedTab>> | null {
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
  if (canonicalTabs) {
    const upsertById = new Map<string, RuntimeSyncedTab>()
    for (const tab of upsertTabs) {
      upsertById.set(tab.tabId, tab)
    }
    const next = new Map<string, Readonly<RuntimeSyncedTab>>()
    for (const tab of canonicalTabs) {
      const upsert = upsertById.get(tab.tabId)
      next.set(tab.tabId, upsert ? resolveTab(upsert) : (current.get(tab.tabId) ?? resolveTab(tab)))
    }
    return next
  }
  let changed = false
  for (const tabId of removedTabIds) {
    if (current.has(tabId)) {
      changed = true
      break
    }
  }
  const updated: [string, Readonly<RuntimeSyncedTab>][] = []
  for (const tab of upsertTabs) {
    const existing = current.get(tab.tabId)
    const resolved = resolveTab(tab)
    if (resolved !== existing) {
      updated.push([tab.tabId, resolved])
      changed = true
    }
  }
  if (!changed) {
    return null
  }
  const next = new Map(current)
  for (const tabId of removedTabIds) {
    next.delete(tabId)
  }
  for (const [tabId, resolved] of updated) {
    next.set(tabId, resolved)
  }
  return next
}

/** Owns synced tab records and immutable-tab identity caching for `TerminalIdentitySource`. */
export class TerminalTabIdentity {
  private tabRecords = new Map<string, Readonly<RuntimeSyncedTab>>()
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
    canonicalTabs?: readonly RuntimeSyncedTab[]
  ): boolean => {
    if (upsertTabs.length === 0 && removedTabIds.length === 0 && !canonicalTabs) {
      return false
    }
    const next = patchSyncedTabs(
      this.tabRecords,
      upsertTabs,
      removedTabIds,
      this.copiedTabs,
      canonicalTabs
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
    const removed = this.tabRecords.delete(id)
    if (removed) {
      this.onStructureChanged()
      this.onChanged()
    }
    return removed
  }

  clearTabs = (): void => {
    if (this.tabRecords.size > 0) {
      this.tabRecords.clear()
      this.onStructureChanged()
      this.onChanged()
      this.onCleared()
    }
  }
}
