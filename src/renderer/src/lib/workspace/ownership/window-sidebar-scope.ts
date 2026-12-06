import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import type { ProjectWindowScope } from '../../../../../shared/sidebar-list/project-window-scope'
import type {
  WindowClaim,
  WindowOwnershipSnapshot,
  WindowWorkspaceRef
} from '../../../../../shared/window-ownership/window-claims'
import {
  currentWindowKey,
  isProjectWindow,
  isSingleWorkspaceWindow,
  isTabWindow
} from './window-ownership-identity'

/** Resolve the sidebar scope for project, workspace, and tab secondary windows from a live ownership snapshot. */
export function resolveWindowSidebarScope(
  snapshot: WindowOwnershipSnapshot,
  primaryClaim: WindowClaim | null,
  workspaceRef: WindowWorkspaceRef | null
): ProjectWindowScope | undefined {
  if (isProjectWindow()) {
    return primaryClaim?.kind === 'project'
      ? {
          kind: 'project',
          windowKey: currentWindowKey(),
          hostId: primaryClaim.hostId,
          repoId: primaryClaim.repoId,
          snapshot
        }
      : { kind: 'pending' }
  }
  if (isSingleWorkspaceWindow()) {
    return workspaceRef
      ? {
          kind: isTabWindow() ? 'tab' : 'workspace',
          windowKey: currentWindowKey(),
          hostId: workspaceRef.hostId,
          workspaceKey: workspaceRef.workspaceKey,
          repoId: workspaceRef.workspaceKey.includes('::')
            ? getRepoIdFromWorktreeId(workspaceRef.workspaceKey)
            : null,
          snapshot
        }
      : { kind: 'pending' }
  }
  return undefined
}
