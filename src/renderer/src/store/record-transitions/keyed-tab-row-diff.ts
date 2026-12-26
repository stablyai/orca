type KeyedSnapshot = Readonly<Record<string, unknown>>
type Keyed = KeyedSnapshot | ReadonlyMap<string, unknown>
type Row = { id: string }
type TabOwner = { continues(before: Row, after: Row): boolean }
export type TabRowChange<T extends Row> = {
  before: T | undefined
  after: T | undefined
}
export type TabRowChanges<T extends Row> = ReadonlyMap<string, ReadonlyMap<string, TabRowChange<T>>>
const rowsBySnapshot = new WeakMap<Keyed, TabRowChanges<Row> | 'unknown'>()
// Follow a guarded row through edits only. Snapshots and delete/recreate start a new owner.
const guardedOwners = new WeakMap<Row, TabOwner | undefined>()
const guardedRows = new WeakSet<readonly Row[]>()

export function trackTabOwners<T extends Row>(tabs: readonly T[], same: (a: T, b: T) => boolean) {
  guardedRows.add(tabs)
  const owners = new Set<TabOwner | undefined>()
  for (const tab of tabs) {
    const owner = guardedOwners.get(tab) ?? { continues: same }
    guardedOwners.set(tab, owner)
    owners.add(owner)
  }
  return (tab: T) => owners.has(guardedOwners.get(tab))
}

export function carryTabOwner<T extends Row>(tab: T, next: T): T {
  // A reordered duplicate with no guard must not inherit one from its new position.
  guardedOwners.set(next, guardedOwners.get(tab))
  return next
}

function rows(record: KeyedSnapshot, key: string): readonly Row[] | undefined {
  const value = Object.hasOwn(record, key) ? record[key] : undefined
  return Array.isArray(value) ? value : undefined
}

export function recordTabRowChanges(
  previous: KeyedSnapshot,
  next: KeyedSnapshot,
  keys: Iterable<string>
): Set<string> {
  const tabIds = new Set<string>()
  const changed = new Map<string, Map<string, TabRowChange<Row>>>()
  let reordered = false
  for (const workspaceId of keys) {
    const previousRows = rows(previous, workspaceId)
    const nextRows = rows(next, workspaceId)
    if (previousRows === nextRows) {
      continue
    }
    const guarded = previousRows && guardedRows.has(previousRows)
    if (guarded && nextRows?.length) {
      guardedRows.add(nextRows)
    }
    const before = new Map<string, number>()
    previousRows?.forEach((tab, index) => before.set(tab.id, index))
    const changes = new Map<string, TabRowChange<Row>>()
    let lastPosition = -1
    for (let index = 0; nextRows && index < nextRows.length; index++) {
      const tab = nextRows[index]
      const position = before.get(tab.id)
      const previousTab = position === undefined ? undefined : previousRows?.[position]
      if (position !== undefined) {
        reordered ||= position < lastPosition
        lastPosition = position
      }
      if (previousTab !== tab) {
        const atIndex = previousRows?.[index]
        const prior = guarded && (atIndex?.id === tab.id ? atIndex : previousTab)
        const owner = prior && guardedOwners.get(prior)
        if (prior && owner && owner.continues(prior, tab) && !guardedOwners.has(tab)) {
          guardedOwners.set(tab, owner)
        }
        tabIds.add(tab.id)
        changes.set(tab.id, { before: previousTab, after: tab })
      }
      before.delete(tab.id)
    }
    for (const [id, position] of before) {
      tabIds.add(id)
      changes.set(id, { before: previousRows?.[position], after: undefined })
    }
    changed.set(workspaceId, changes)
  }
  // Changed rows cannot describe which duplicate entity wins after a reorder.
  rowsBySnapshot.set(next, reordered ? 'unknown' : changed)
  return tabIds
}

export function tabRowChangesForSnapshot(
  snapshot: Keyed
): TabRowChanges<Row> | 'unknown' | undefined {
  return rowsBySnapshot.get(snapshot)
}
