import {
  type GitWorktreeChange,
  gitStageParams
} from '../../../../../shared/git/paths/git-worktree-change'
import { toRuntimeWorktreeSelector } from '../../../runtime/rpc/targets/runtime-worktree-selector'
import type { ConflictResolution } from '../../../../../shared/source-control/listing/source-control-entry-actions'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import {
  resolveRuntimeFilePath,
  resolveRuntimeWorktreeByPath
} from '../workspaces/web-runtime-worktree-catalog'

export async function mutateGitPath(
  method: string,
  worktreePath: string,
  filePath: GitWorktreeChange
): Promise<void> {
  if (typeof filePath !== 'string') {
    const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
    await callRuntimeResult(method, { worktree: toRuntimeWorktreeSelector(worktree.id), filePath })
    return
  }
  const file = await resolveRuntimeFilePath(filePath, worktreePath)
  await callRuntimeResult(method, {
    worktree: toRuntimeWorktreeSelector(file.worktree.id),
    filePath: file.relativePath
  })
}

export async function mutateGitPaths(
  method: string,
  worktreePath: string,
  filePaths: GitWorktreeChange[]
): Promise<void> {
  const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
  await callRuntimeResult(method, {
    worktree: toRuntimeWorktreeSelector(worktree.id),
    ...(method === 'git.bulkStage' ? gitStageParams(filePaths) : { filePaths })
  })
}

export async function resolveGitConflict(
  worktreePath: string,
  filePath: string,
  resolution: ConflictResolution
): Promise<void> {
  const file = await resolveRuntimeFilePath(filePath, worktreePath)
  await callRuntimeResult('git.resolveConflict', {
    worktree: toRuntimeWorktreeSelector(file.worktree.id),
    filePath: file.relativePath,
    resolution
  })
}
