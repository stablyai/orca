import type { Repo } from '../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { folderCreateResultWorktree } from '../catalog/runtime-folder-workspace'
import { createRuntimePerforceCopy } from '../../runtime-perforce-copy-commands'
import { invalidateAuthorizedRootsCache } from '../../../ipc/worktrees/removal/registered-worktree-roots-cache'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type { PerforceCopyAnchor } from '../../../perforce/perforce-copy-companions'

export type RuntimeFolderPerforceCopy = {
  worktreeId: string
  /** The copy as the workspace's checkout, for laying out companions and rolling back. */
  anchor: PerforceCopyAnchor
  /** Metadata the copy's workspace records beside the folder-workspace defaults. */
  meta: Partial<WorktreeMeta>
  /** Call after the meta write: a copy's folder is an authorized root only once it is recorded. */
  recorded: () => void
  result: Pick<CreateWorktreeResult, 'perforceCopy'>
}

/**
 * "Create workspace" in a Perforce project makes a copy on its own stream instead of sharing the
 * folder. Null when the request asked for no copy.
 */
// Why a separate module: the folder create sits at the .ts max-lines limit upstream.
export async function createRuntimeFolderPerforceCopy(
  repo: Repo,
  request: RuntimeManagedWorktreeCreateArgs,
  settings: { perforce?: GlobalSettings['perforce'] }
): Promise<RuntimeFolderPerforceCopy | null> {
  if (!request.perforceCopy) {
    return null
  }
  const copy = await createRuntimePerforceCopy(
    repo,
    { workspaceName: request.name, ...request.perforceCopy },
    settings
  )
  return {
    worktreeId: copy.worktreeId,
    anchor: { worktreePath: copy.worktreePath, discard: copy.discard },
    meta: { perforceStream: copy.summary.stream },
    recorded: invalidateAuthorizedRootsCache,
    result: { perforceCopy: copy.summary }
  }
}

/** The folder create's result worktree, plus the copy's summary when the create made one. */
export function folderCopyResult(
  copy: RuntimeFolderPerforceCopy | null,
  worktree: Worktree
): Pick<CreateWorktreeResult, 'worktree' | 'perforceCopy'> {
  return { worktree: folderCreateResultWorktree(worktree), ...copy?.result }
}
