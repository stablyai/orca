import {
  pruneRestoredWindowClaims,
  type PersistedOwnershipWindowRecord,
  type PrunedRestoreClaimsResult
} from '../../../shared/window-ownership/window-claim-restore'
import { hasMembershipClaim } from '../../../shared/window-ownership/window-claims'
import {
  applyRestoreReserveToState,
  refreshRestoreMembershipToState
} from './window-ownership-lifecycle'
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
  loadRecordsPromise: Promise<readonly PersistedOwnershipWindowRecord[]>,
  onClaimsLoaded?: () => void
): Promise<PrunedRestoreClaimsResult> {
  const records = await loadRecordsPromise.catch(
    (): readonly PersistedOwnershipWindowRecord[] => []
  )
  const pruned = pruneRestoredWindowClaims(records, ports.catalog.getRestoreCatalogSnapshot())
  state.restoredRecordsByKey.clear()
  for (const record of pruned.restorable) {
    state.restoredRecordsByKey.set(record.windowKey, record)
  }
  // Apply restored claims immediately so `ownership:get` never blocks on a slow worktree scan (N2).
  applyRestoreReserveToState(state, ports, pruned.restorable)
  onClaimsLoaded?.()
  // Hold main's first snapshot (`ready`) until initial worktree rows load when restoring a project or bot window (F2).
  // Folder workspaces (such as a bot's home) are present synchronously before git worktrees scan, so always
  // let waitForInitialRows() check whether the initial worktree scan is still pending.
  if (hasMembershipClaim(pruned.windowClaims) && ports.catalog.waitForInitialRows) {
    await awaitBounded(ports.catalog.waitForInitialRows(), INITIAL_ROWS_RESTORE_TIMEOUT_MS)
    refreshRestoreMembershipToState(state, ports)
  }
  return pruned
}
