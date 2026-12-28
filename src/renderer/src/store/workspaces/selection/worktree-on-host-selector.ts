import type { Worktree } from '../../../../../shared/worktree/types'
import type { AppState } from '../../types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getIndexedWorktreesById as getCachedWorktreesById } from '../../slices/worktrees/listing/worktree-catalog-index'
import { selectWorktreesByRepo } from '../catalog/workspace-record-fields'
import { worktreeCopyOwnerKey } from '../../slices/worktrees/metadata/worktree-copy-review-clear'
import { worktreeOwnerMatchesHost } from '../../../lib/workspace/ownership/workspace-catalog-owner-index'
import { findSoleHostCopy } from '../../../../../shared/worktree/host-qualified-identity'

/**
 * The one copy of `worktreeId` on `hostId` (STA-4343). Ids repeat across hosts, so a lookup that
 * still matches two copies answers undefined instead of first-wins; callers refuse rather than guess.
 */
export function getWorktreeOnHostFromState(
  state: Pick<AppState, 'worktreesByRepo'>,
  worktreeId: string,
  hostId: ExecutionHostId | undefined
): Worktree | undefined {
  const rows = getCachedWorktreesById(selectWorktreesByRepo(state), worktreeId)
  if (!hostId) {
    return findSoleHostCopy(rows, worktreeCopyOwnerKey)
  }
  // Exact stamps win; a row stamped for another host never answers, even one the same server proxies.
  const exact = rows.filter((row) => row.hostId === hostId)
  return findSoleHostCopy(
    exact.length > 0
      ? exact
      : rows.filter((row) => !row.hostId && worktreeOwnerMatchesHost(row, hostId)),
    worktreeCopyOwnerKey
  )
}

/**
 * The one copy a selection names. A paired server's SSH workspace is selected under the server's
 * host, so that server's own copy of the same id makes the selection ambiguous: undefined.
 */
export function getSelectedWorktreeFromState(
  state: Pick<AppState, 'worktreesByRepo'>,
  worktreeId: string,
  selectedHostId: ExecutionHostId
): Worktree | undefined {
  const rows = getCachedWorktreesById(selectWorktreesByRepo(state), worktreeId)
  return findSoleHostCopy(
    rows.filter((row) => worktreeOwnerMatchesHost(row, selectedHostId)),
    worktreeCopyOwnerKey
  )
}
