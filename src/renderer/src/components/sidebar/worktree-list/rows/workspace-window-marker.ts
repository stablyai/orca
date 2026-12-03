import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WindowOwnershipSnapshot } from '../../../../../../shared/window-ownership/window-claims'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import {
  currentWindowKey,
  isMainWindow,
  ownerWindowKeyOfWorkspace,
  primaryClaimForCurrentWindow
} from '@/lib/workspace/ownership/window-ownership-client'

export type WorkspaceWindowMarker = {
  readonly ownerWindowKey: string
  readonly label: string
}

/**
 * Shared marker predicate for all window kinds (main W21/W22 and project windows N1/W4/W5):
 * any row whose O1 owner (`ownerByWorkspace`) is not this window renders as a non-local marker
 * pointing at that owning window.
 */
export function resolveWorkspaceWindowMarker(args: {
  readonly worktree: Worktree
  readonly repo: Repo | undefined
  readonly defaultHostId: ExecutionHostId
  readonly snapshot: WindowOwnershipSnapshot
}): WorkspaceWindowMarker | null {
  // Wait for a secondary window's own claim to commit before marking rows against it.
  if (!isMainWindow() && !primaryClaimForCurrentWindow(args.snapshot)) {
    return null
  }
  const hostId = getWorktreeExecutionHostId(args.worktree, args.repo, args.defaultHostId)
  const ownerWindowKey = ownerWindowKeyOfWorkspace(args.worktree.id, hostId, args.snapshot)
  if (ownerWindowKey === currentWindowKey()) {
    return null
  }
  return {
    ownerWindowKey,
    label: formatWindowLabel(ownerWindowKey, args.snapshot)
  }
}
