import { useCallback, useRef, type Dispatch, type SetStateAction } from 'react'
import type { NestedRepositoryStatusEntry } from '../../../../../../shared/git/status/nested-repository-status-types'

/** Queue entries resolved by one IPC reply and flush them into a single render. */
export function useNestedRepositoryStatusBatch(
  setStatuses: Dispatch<SetStateAction<Record<string, NestedRepositoryStatusEntry>>>
): {
  applyStatusEntry: (entry: NestedRepositoryStatusEntry) => void
  resetStatusBatch: () => void
} {
  const pendingRef = useRef<NestedRepositoryStatusEntry[]>([])
  const scheduledRef = useRef(false)
  const generationRef = useRef(0)

  const applyStatusEntry = useCallback(
    (entry: NestedRepositoryStatusEntry): void => {
      pendingRef.current.push(entry)
      if (scheduledRef.current) {
        return
      }
      scheduledRef.current = true
      const generation = generationRef.current
      queueMicrotask(() => {
        if (generationRef.current !== generation) {
          return
        }
        scheduledRef.current = false
        const entries = pendingRef.current
        pendingRef.current = []
        if (entries.length === 0) {
          return
        }
        setStatuses((previous) => {
          const next = { ...previous }
          for (const pending of entries) {
            next[pending.repositoryPath] = pending
          }
          return next
        })
      })
    },
    [setStatuses]
  )

  const resetStatusBatch = useCallback((): void => {
    generationRef.current += 1
    pendingRef.current = []
    scheduledRef.current = false
  }, [])

  return { applyStatusEntry, resetStatusBatch }
}
