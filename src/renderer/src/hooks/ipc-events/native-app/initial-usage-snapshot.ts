import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  applyAccountUsageUpdates,
  setAccountUsageUpdate,
  type AccountUsageUpdate
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'

export function createInitialUsageSnapshot(
  fetchSnapshot: () => Promise<RateLimitState>,
  publish: (snapshot: RateLimitState) => void,
  stopWatching: () => void
) {
  let status: 'waiting' | 'reading' | 'done' = 'waiting'
  const updates = new Map<string, AccountUsageUpdate>()
  function finish(): void {
    if (status !== 'done') {
      status = 'done'
      updates.clear()
      stopWatching()
    }
  }
  return {
    finish,
    push(state: RateLimitState) {
      finish()
      publish(state)
    },
    remember(deltas: readonly AccountUsageUpdate[]) {
      if (status !== 'done') {
        for (const delta of deltas) {
          setAccountUsageUpdate(updates, delta)
        }
      }
    },
    read() {
      if (status !== 'waiting') {
        return
      }
      status = 'reading'
      return fetchSnapshot().then(
        (state) => {
          // A full push owns the base. Until then keep deltas across failed reads.
          if (status === 'reading') {
            const snapshot = applyAccountUsageUpdates(state, [...updates.values()])
            finish()
            publish(snapshot)
          }
        },
        () => {
          if (status === 'reading') {
            status = 'waiting'
          }
        }
      )
    }
  }
}
