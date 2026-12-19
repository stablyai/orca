import type { WorkerTerminalResourceRow } from '../../terminal-authority/release/worker-terminal-ownership'

// Index scans return equal updated_at rows in rowid ASC order; prefer active rows and break ties by latest rowid.
export function pickCurrentWorkerTerminalResource(
  rows: readonly WorkerTerminalResourceRow[]
): WorkerTerminalResourceRow | undefined {
  let bestActive: WorkerTerminalResourceRow | undefined
  let bestReleased: WorkerTerminalResourceRow | undefined
  for (const row of rows) {
    const released = row.ownership_state === 'released' || row.release_state === 'released'
    if (!released) {
      if (!bestActive || row.updated_at >= bestActive.updated_at) {
        bestActive = row
      }
    } else if (!bestReleased || row.updated_at >= bestReleased.updated_at) {
      bestReleased = row
    }
  }
  return bestActive ?? bestReleased
}
