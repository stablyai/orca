import type {
  RuntimeWorktreePsResult,
  RuntimeWorktreePsSummary
} from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  isWorkspaceOwnedBySomeoneElse
} from '../../../../shared/workspace-view/workspace-creator-visibility'
import type { RpcContext } from '../core'
import { isHostOwnPhone } from '../callers/host-own-phone'
import {
  preserveSortedWorktreePsRows,
  readWorktreePsRowToken,
  stampImmutableWorktreePsRow
} from '../../workspaces/process-listing/worktree-ps-row-identity'

// Keyed by immutable source row so derived clones get a distinct token and GC with the source row.
const otherClientRowCache = new WeakMap<RuntimeWorktreePsSummary, RuntimeWorktreePsSummary>()

function markRowOtherClient(row: RuntimeWorktreePsSummary): RuntimeWorktreePsSummary {
  if (readWorktreePsRowToken(row) === undefined) {
    return { ...row, desktopOtherClient: true as const }
  }
  let cached = otherClientRowCache.get(row)
  if (!cached) {
    cached = stampImmutableWorktreePsRow({ ...row, desktopOtherClient: true as const })
    otherClientRowCache.set(row, cached)
  }
  return cached
}

/** Mark ownership for this host's phone to apply its filter; delegated phones belong to another desktop whose view this host cannot infer. */
export function markWorktreePsOtherClientRows<T extends RuntimeWorktreePsResult>(
  result: T,
  context: Pick<RpcContext, 'clientKind' | 'pairedDeviceParentId'>
): T {
  if (!isHostOwnPhone(context)) {
    return result
  }
  let marked = false
  const worktrees = result.worktrees.map((row) => {
    if (!isWorkspaceOwnedBySomeoneElse(row, EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT)) {
      return row
    }
    marked = true
    return markRowOtherClient(row)
  })
  return marked
    ? { ...result, worktrees: preserveSortedWorktreePsRows(result.worktrees, worktrees) }
    : result
}
