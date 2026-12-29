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
  const snapshots = useMemo(() => {
    let copied: typeof active | null = null
    for (let i = 0; i < active.length; i++) {
      const { thread, row } = active[i]
      if (!row || row.chat || row.provider || row.tabOnly) {
        continue
      }
      const recovered = recoverRecent(row)
      const saved = recoverBase(row, recent)
      if ((recovered === row) === (saved === row)) {
        continue
      }
      if (!copied) {
        copied = active.slice()
      }
      copied[i] = { thread, row: recovered !== row ? recovered : saved }
    }
    return copied ?? active
  }, [active, recoverBase, recoverRecent, recent])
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
