import { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { providerForSameTurn } from './thread-provider'
import { otherRouteKey, type DirectHosts, type SavedThread } from './thread-record'
import type { useActiveThreadRecords } from './use-active-thread-records'

export function useThreadSnapshots(
  active: ReturnType<typeof useActiveThreadRecords>['active'],
  base: Map<string, SavedThread>,
  recent: Map<string, SavedThread>,
  directHosts?: DirectHosts
) {
  const recoverBase = useMemo(() => providerForSameTurn(base, directHosts), [base, directHosts])
  const recoverRecent = useMemo(
    () => providerForSameTurn(recent, directHosts),
    [recent, directHosts]
  )
  const snapshots = useMemo(() => {
    const liveKeys = directHosts?.size ? new Set(active.map(({ row }) => row?.key)) : undefined
    let copied: typeof active | null = null
    let openKeys: Set<string | undefined> | undefined
    const reopens = (row: SavedThread) => {
      const other = directHosts && otherRouteKey(row, directHosts)
      const saved =
        recent.get(row.key) ??
        base.get(row.key) ??
        (other ? (recent.get(other) ?? base.get(other)) : undefined)
      if (!saved || saved.deleted) {
        return false
      }
      // Another pane that already runs the session keeps its own row.
      if (!openKeys) {
        openKeys = new Set(active.map(({ row }) => row?.key))
      }
      if (openKeys.has(row.key) || (other && openKeys.has(other))) {
        return false
      }
      // A second tab that resumes this session keeps its own row.
      openKeys.add(row.key)
      return true
    }
    for (let i = 0; i < active.length; i++) {
      const { thread, row, resumed } = active[i]
      if (resumed && reopens(resumed)) {
        if (!copied) {
          copied = active.slice()
        }
        copied[i] = { thread, row: resumed }
        continue
      }
      if (!row || row.chat || row.provider || row.tabOnly) {
        continue
      }
      const recovered = recoverRecent(row, undefined, liveKeys)
      const saved = recoverBase(row, recent, liveKeys)
      if ((recovered === row) === (saved === row)) {
        continue
      }
      if (!copied) {
        copied = active.slice()
      }
      copied[i] = { thread, row: recovered !== row ? recovered : saved }
    }
    return copied ?? active
  }, [active, recoverBase, recoverRecent, base, recent, directHosts])
  // Fold the small live overlay into history only when a pane leaves or changes identity.
  const missing = useMemo(() => {
    const rows = new Map<string, SavedThread>()
    if (recent.size === 0) {
      return rows
    }
    const keys = new Set(snapshots.map(({ row }) => row?.key))
    for (const [key, row] of recent) {
      if (!keys.has(key)) {
        rows.set(key, row)
      }
    }
    return rows
  }, [snapshots, recent])
  const departing = useShallow((rows: typeof missing) => rows)(missing)
  const archivedRows = useMemo(() => {
    if (!departing.size) {
      return base
    }
    const rows = new Map(base)
    departing.forEach((row, key) => rows.set(key, row))
    return rows
  }, [departing, base])
  return { archivedRows, snapshots, departing }
}
