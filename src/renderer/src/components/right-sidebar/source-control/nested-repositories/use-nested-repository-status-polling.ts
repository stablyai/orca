import { useEffect, type RefObject } from 'react'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'
import type { NestedRepositoryStatusEntry } from '../../../../../../shared/git/status/nested-repository-status-types'
import type { NestedRepository } from './nested-repository-scan'

const STATUS_POLL_INTERVAL_MS = 15_000
// Poll only repositories with changes between full sweeps so many nested repos stay cheap.
const FULL_STATUS_SWEEP_EVERY_TICKS = 4

/** Keep a visible panel's nested repository statuses current, reading changed repos on most ticks. */
export function useNestedRepositoryStatusPolling({
  enabled,
  repositoriesRef,
  statusesRef,
  readStatuses
}: {
  enabled: boolean
  repositoriesRef: RefObject<NestedRepository[]>
  statusesRef: RefObject<Record<string, NestedRepositoryStatusEntry>>
  readStatuses: (repositories: readonly NestedRepository[]) => Promise<void>
}): void {
  useEffect(() => {
    if (!enabled) {
      return
    }
    let ticks = 0
    const timer = window.setInterval(() => {
      if (!isWindowVisible() || document.visibilityState !== 'visible') {
        return
      }
      const repositories = repositoriesRef.current
      if (repositories.length === 0) {
        return
      }
      ticks += 1
      const refreshAll = ticks % FULL_STATUS_SWEEP_EVERY_TICKS === 0
      const toRead = refreshAll
        ? repositories
        : repositories.filter((repository) => {
            const entry = statusesRef.current[repository.path]
            return (
              entry === undefined ||
              entry.error !== undefined ||
              (entry.status?.entries.length ?? 0) > 0
            )
          })
      if (toRead.length > 0) {
        void readStatuses(toRead)
      }
    }, STATUS_POLL_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [enabled, readStatuses, repositoriesRef, statusesRef])
}
