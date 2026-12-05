import {
  pruneRestoredWindowClaims,
  type PersistedOwnershipWindowRecord,
  type PrunedRestoreClaimsResult
} from '../../../shared/window-ownership/window-claim-restore'
import { hasMembershipClaim } from '../../../shared/window-ownership/window-claims'
import { applyRestoreReserveToState } from './window-ownership-lifecycle'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

const INITIAL_ROWS_RESTORE_TIMEOUT_MS = 5_000

function awaitBounded(promise: Promise<void>, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs)
    timer.unref?.()
    void promise.then(
      () => {
        clearTimeout(timer)
        resolve()
      },
      () => {
        clearTimeout(timer)
        resolve()
      }
    )
  })
}

export async function runBeginRestore(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  loadRecordsPromise: Promise<readonly PersistedOwnershipWindowRecord[]>
): Promise<PrunedRestoreClaimsResult> {
  const records = await loadRecordsPromise.catch(
    (): readonly PersistedOwnershipWindowRecord[] => []
  )
  const pruned = pruneRestoredWindowClaims(records, ports.catalog.getRestoreCatalogSnapshot())
  state.restoredRecordsByKey.clear()
  for (const record of pruned.restorable) {
    state.restoredRecordsByKey.set(record.windowKey, record)
  }
  // Hold main's first snapshot until initial rows load when restoring a project or bot window (F2).
  if (hasMembershipClaim(pruned.windowClaims) && ports.catalog.waitForInitialRows) {
    const initialRows = [...ports.catalog.getMembershipInput().rows]
    if (initialRows.length === 0) {
      await awaitBounded(ports.catalog.waitForInitialRows(), INITIAL_ROWS_RESTORE_TIMEOUT_MS)
    }
  }
  applyRestoreReserveToState(state, ports, pruned.restorable)
  return pruned
}
