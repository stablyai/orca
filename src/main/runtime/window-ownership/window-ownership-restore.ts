import {
  pruneRestoredWindowClaims,
  type PersistedOwnershipWindowRecord,
  type PrunedRestoreClaimsResult
} from '#shared/window-ownership/window-claim-restore'
import { hasMembershipClaim, MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import { diffWorkspaceOwners } from '#shared/window-ownership/window-owner-resolution'
import { applyRestoreReserveToState } from './window-ownership-lifecycle'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'
import { planWindowMembership } from './window-ownership-membership'
import { normalizeMembershipInput } from './window-ownership-validation'

const INITIAL_ROWS_RESTORE_TIMEOUT_MS = 5_000

function awaitBounded(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs)
    timer.unref?.()
    void promise.then(
      () => {
        clearTimeout(timer)
        resolve(true)
      },
      () => {
        clearTimeout(timer)
        resolve(false)
      }
    )
  })
}

/** Recompute restored project/bot membership ownership once initial worktree rows arrive, serialized with moves. */
async function refreshRestoreMembershipToState(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts
): Promise<void> {
  while (true) {
    const windowClaims = state.currentWindowClaims()
    if (windowClaims.length === 0) {
      return
    }
    const { membershipInput } = normalizeMembershipInput(ports.catalog.getMembershipInput())
    const { roots, desired, claimByWorkspace } = planWindowMembership(
      windowClaims,
      membershipInput,
      state
    )
    const diff = diffWorkspaceOwners(state.applied, desired)
    const transferring = diff.changes
      .filter((change) => state.isTransferring(change.workspace))
      .map((change) => change.workspace)
    if (transferring.length > 0) {
      await Promise.all(transferring.map((ws) => state.whenUnlocked(ws)))
      continue
    }
    const parentChanged = state.syncParentWindowKeys(roots)
    let ownersChanged = false
    for (const change of diff.changes) {
      if (change.toWindowKey === MAIN_WINDOW_KEY) {
        if (state.applied.delete(change.workspace)) {
          ownersChanged = true
        }
      } else if (
        !state.closingWindows.has(change.toWindowKey) &&
        state.applied.get(change.workspace) !== change.toWindowKey
      ) {
        state.applied.set(change.workspace, change.toWindowKey)
        ownersChanged = true
      }
    }
    state.rememberAppliedClaims(claimByWorkspace, diff)
    if (parentChanged || ownersChanged) {
      state.publishStateChanged(ports)
    }

    return
  }
}

export async function runBeginRestore(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  loadRecordsPromise: Promise<readonly PersistedOwnershipWindowRecord[]>,
  onClaimsLoaded?: () => void,
  enqueueMutation?: (task: () => Promise<void>) => Promise<void>,
  onRowsSettled?: (arrived: boolean) => void,
  owners?: Readonly<Record<string, string>>
): Promise<PrunedRestoreClaimsResult> {
  const records = await loadRecordsPromise.catch(
    (): readonly PersistedOwnershipWindowRecord[] => []
  )
  const catalog = ports.catalog.getRestoreCatalogSnapshot()
  const pruned = pruneRestoredWindowClaims(records, catalog)
  state.restoredRecordsByKey.clear()
  for (const record of pruned.restorable) {
    state.restoredRecordsByKey.set(record.windowKey, record)
  }
  // Apply restored claims immediately so `ownership:get` never blocks on a slow worktree scan.
  applyRestoreReserveToState(state, ports, pruned.restorable, catalog, owners)
  onClaimsLoaded?.()
  // Hold main's first snapshot (`ready`) until initial worktree rows load when restoring a project or bot window.
  // Folder workspaces (such as a bot's home) are present synchronously before git worktrees scan, so always
  // let waitForInitialRows() check whether the initial worktree scan is still pending.
  if (hasMembershipClaim(pruned.windowClaims) && ports.catalog.waitForInitialRows) {
    onRowsSettled?.(false)
    const arrived = await awaitBounded(
      ports.catalog.waitForInitialRows(),
      INITIAL_ROWS_RESTORE_TIMEOUT_MS
    )
    onRowsSettled?.(arrived)
    const refresh = (): Promise<void> => refreshRestoreMembershipToState(state, ports)
    await (enqueueMutation ? enqueueMutation(refresh) : refresh())
  }
  return pruned
}
