import type { ConfirmedUnsavedDiscards } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { toSshExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store'
import { runEnclosingWorktreeRemoval } from '@/store/workspaces/selection/active-worktree-deselection-intent'
import type { SshHostRemoveResolution } from './ssh-host-remove-resolution'

export type ClearSshHostWorkspacesResult = {
  /** Failed IDs prevent reporting the SSH target as fully removed. */
  failedIds: string[]
  cleanupError?: string
}

export async function clearSshHostWorkspaces(
  resolution: SshHostRemoveResolution,
  confirmedDiscards?: ConfirmedUnsavedDiscards
): Promise<ClearSshHostWorkspacesResult> {
  const { targetId, hostRepoIds } = resolution
  const hostId = toSshExecutionHostId(targetId)
  return runEnclosingWorktreeRemoval({ hostId }, async () => {
    const { createRemoveProjectBody } = await import('@/store/repos/repo-removal')
    const result = window.api.ssh.removeTargetWithProjects({
      id: targetId,
      projectIds: hostRepoIds,
      worktreeIds: resolution.workspaceWorktreeIds
    })
    const removed = result.then(
      ({ failedIds }) => {
        const ids = new Set(hostRepoIds)
        for (const failed of failedIds) {
          ids.delete(failed)
        }
        return ids
      },
      () => new Set<string>()
    )
    // Capture tabs and drafts before the host's first catalog update. Main finishes even if this window closes.
    const { removeProject } = createRemoveProjectBody(
      useAppStore.setState,
      useAppStore.getState,
      removed
    )
    const cleanup = hostRepoIds.map((id) => removeProject(id, { hostId, confirmedDiscards }))
    const response = await result
    await Promise.all(cleanup)
    if (response.removeError !== undefined) {
      throw new Error(response.removeError)
    }
    return response
  })
}
