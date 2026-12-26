import { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { providerForSameTurn } from './thread-provider'
import type { SavedThread } from './thread-record'
import type { useActiveThreadRecords } from './use-active-thread-records'

export function useThreadSnapshots(
  active: ReturnType<typeof useActiveThreadRecords>['active'],
  base: Map<string, SavedThread>,
  recent: Map<string, SavedThread>
) {
  const recoverBase = useMemo(() => providerForSameTurn(base), [base])
  const recoverRecent = useMemo(() => providerForSameTurn(recent), [recent])
  const snapshots = useMemo(
    () =>
      active.map(({ thread, row }) => {
        if (!row || row.chat || row.provider) {
          return { thread, row }
        }
        const recovered = recoverRecent(row)
        const saved = recoverBase(row, recent)
        if (recovered !== row && saved !== row) {
          return { thread, row }
        }
        return { thread, row: recovered !== row ? recovered : saved }
      }),
    [active, recoverBase, recoverRecent, recent]
  )
  // Fold the small live overlay into history only when a pane leaves or changes identity.
  const departing = useShallow((current: typeof snapshots) => {
    const keys = new Set(current.map(({ row }) => row?.key))
    const rows = new Map<string, SavedThread>()
    for (const [key, row] of recent) {
      if (!keys.has(key)) {
        rows.set(key, row)
      }
    }
    return rows
  })(snapshots)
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
