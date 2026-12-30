import { composeWorktreeId, getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'

/** The user removed these workspaces here: main must not keep their unsaved texts for a return. */
export function forgetRemovedWorkspaceContent(
  environmentId: string | null | undefined,
  workspacesRemoved: readonly string[]
): void {
  if (environmentId && workspacesRemoved.length > 0) {
    void window.api?.session
      ?.savePureClientDesktopOverlay?.(environmentId, { workspacesRemoved })
      ?.catch((error) => console.warn('[layout-owner] a removed workspace kept its texts', error))
  }
}

/** The nested ones the user confirmed go with their parent. */
export function forgetRemovedWorktreeContent(
  environmentId: string | null | undefined,
  worktreeId: string,
  nested: readonly { path: string }[] = []
): void {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const removed = [worktreeId, ...nested.map(({ path }) => composeWorktreeId(repoId, path))]
  forgetRemovedWorkspaceContent(environmentId, [...new Set(removed)])
}
