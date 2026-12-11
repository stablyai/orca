import { useEffect, type RefObject } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { NestedRepositoryStatusEntry } from '../../../../../../shared/git/status/nested-repository-status-types'
import type { NestedRepository } from './nested-repository-scan'

const STATUS_POLL_INTERVAL_MS = 15_000
// Poll only repositories with changes between full sweeps so many nested repos stay cheap.
const FULL_STATUS_SWEEP_EVERY_TICKS = 4

/** Keep a visible panel's nested repository statuses current, reading changed repos on most ticks. */
export function useNestedRepositoryStatusPolling({
  enabled,
  canPoll,
  repositoriesRef,
  statusesRef,
  readStatuses
}: {
  enabled: boolean
  canPoll: () => boolean
  repositoriesRef: RefObject<NestedRepository[]>
  statusesRef: RefObject<Record<string, NestedRepositoryStatusEntry>>
  readStatuses: (
    repositories: readonly NestedRepository[],
    options?: { reuseLineStats?: boolean }
  ) => Promise<void>
}): void {
  useEffect(() => {
    if (!enabled) {
      return
    }
    let ticks = 0
    return installWindowVisibilityInterval({
      // A mounted panel already reads statuses; keep the first interval tick for the timer.
      runOnVisible: () => {},
      intervalMs: STATUS_POLL_INTERVAL_MS,
      slowWhileUnfocused: true,
      run: () => {
        const repositories = repositoriesRef.current
        if (repositories.length === 0 || !canPoll()) {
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
          // Reuse cached line stats: a poll must not recompute numstat for every repository.
          void readStatuses(toRead, { reuseLineStats: true })
        }
      }
    })
  }, [canPoll, enabled, readStatuses, repositoriesRef, statusesRef])
}
