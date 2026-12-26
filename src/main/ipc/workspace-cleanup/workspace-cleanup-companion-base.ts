import { resolveWorktreeAddBaseRef } from '../../../shared/worktree/base-refs/base-ref'
import type { TaskFolderMemberCheckout } from '../../../shared/project/task-folder/task-folder-types'
import type { Worktree } from '../../../shared/worktree/types'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { taskFolderBaseCandidates } from '../../runtime/workspaces/task-folder/task-folder-remote-base'
import type { WorkspaceCleanupRepoRefs } from './workspace-cleanup-merge-evidence'
import {
  withWorkspaceCleanupTimeout,
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError
} from './workspace-cleanup-scan-primitives'

function projectMemberBaseCandidates(
  store: Pick<RuntimeStore, 'getProjects'>,
  { memberId }: TaskFolderMemberCheckout,
  { projectId }: Worktree
): string[] {
  const project = projectId ? store.getProjects().find(({ id }) => id === projectId) : undefined
  const member = project?.members?.find(({ id }) => id === memberId)
  return taskFolderBaseCandidates(
    member?.defaultBaseBranch,
    member?.defaultRemote?.trim() || 'origin'
  )
}

/** For workspaces made before each member recorded its base. */
export async function resolveProjectMemberBase(
  store: Pick<RuntimeStore, 'getProjects'>,
  companion: TaskFolderMemberCheckout,
  workspace: Worktree,
  repoRefs: WorkspaceCleanupRepoRefs,
  signal: AbortSignal | undefined
): Promise<string | undefined> {
  const candidates = projectMemberBaseCandidates(store, companion, workspace)
  const exists = async (ref: string): Promise<boolean> => (await repoRefs.commitOid(ref)) !== null
  const resolve = async (): Promise<string | undefined> => {
    for (const candidate of candidates) {
      const ref = await resolveWorktreeAddBaseRef(candidate, exists)
      if (ref.startsWith('refs/') && (await exists(ref))) {
        return ref
      }
    }
    return undefined
  }
  if (candidates.length === 0) {
    return undefined
  }
  try {
    return await withWorkspaceCleanupTimeout(
      resolve,
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out resolving a base branch.',
      signal
    )
  } catch (error) {
    if (error instanceof WorkspaceCleanupScanCancelledError) {
      throw error
    }
    return undefined
  }
}
