import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipSnapshot
} from '../../../../../../shared/window-ownership/window-claims'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { translate } from '@/i18n/i18n'
import {
  currentWindowKey,
  currentWindowProjectClaim,
  isProjectWindow,
  ownerWindowKeyOfWorkspace,
  windowNumberForWindowKey
} from '@/lib/workspace/ownership/window-ownership-client'

export type NestedWindowMarker = {
  readonly ownerWindowKey: string
  readonly label: string
}

/**
 * In a project window, a workspace whose own claim belongs to another window (N1, W4, W5, W21)
 * renders as a non-local marker row pointing at that owning window.
 */
export function resolveProjectWindowNestedMarker(args: {
  readonly worktree: Worktree
  readonly repo: Repo | undefined
  readonly defaultHostId: ExecutionHostId
  readonly snapshot: WindowOwnershipSnapshot
}): NestedWindowMarker | null {
  if (!isProjectWindow()) {
    return null
  }
  // Wait for the project window's own claim to commit before tagging rows as markers.
  if (!currentWindowProjectClaim(args.snapshot)) {
    return null
  }
  const hostId = getWorktreeExecutionHostId(args.worktree, args.repo, args.defaultHostId)
  const ownerWindowKey = ownerWindowKeyOfWorkspace(args.worktree.id, hostId, args.snapshot)
  // Any workspace listed here belongs to this project's lineage; main fallback is only a brief pre-push gap.
  if (ownerWindowKey === currentWindowKey() || ownerWindowKey === MAIN_WINDOW_KEY) {
    return null
  }
  const windowNumber = windowNumberForWindowKey(ownerWindowKey, args.snapshot)
  const label =
    windowNumber !== null
      ? translate('sidebar.projectWindow.markerWindow', 'Window {{number}}', {
          number: windowNumber
        })
      : translate('sidebar.projectWindow.markerOtherWindow', 'Other window')
  return { ownerWindowKey, label }
}
