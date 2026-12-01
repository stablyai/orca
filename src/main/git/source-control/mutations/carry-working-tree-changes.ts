import { resolve } from 'node:path'
import {
  carryWorkingTreeChanges,
  type WorkingTreeCarryResult
} from '../../../../shared/git/working-tree-carry/working-tree-change-carry'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { gitOptionsForWorktree } from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { runWithGitReadCacheInvalidation } from '../git-read-cache-invalidation'
import {
  copyNodeWorkingTreeEntry,
  findNodeSymlinkedAncestor,
  nodeWorkingTreeEntryExists,
  removeNodeWorkingTreeEntry,
  sumNodeEntrySizes
} from './working-tree-change-carry-node-fs'

const carriesInFlight = new Set<string>()

export async function carryLocalWorkingTreeChanges(
  sourcePath: string,
  targetPath: string,
  options: GitRuntimeOptions
): Promise<WorkingTreeCarryResult> {
  const key = resolve(targetPath)
  if (sourcePath === targetPath || carriesInFlight.has(key)) {
    return { ok: false, reason: 'target_dirty' }
  }
  carriesInFlight.add(key)
  try {
    return await runWithGitReadCacheInvalidation(() =>
      carryWorkingTreeChanges(
        {
          git: async (args, cwd) =>
            (await gitExecFileAsync(args, gitOptionsForWorktree(cwd, options))).stdout,
          sumEntrySizes: sumNodeEntrySizes,
          copyEntry: copyNodeWorkingTreeEntry,
          removeEntry: removeNodeWorkingTreeEntry,
          entryExists: nodeWorkingTreeEntryExists,
          findSymlinkedAncestor: findNodeSymlinkedAncestor
        },
        sourcePath,
        targetPath
      )
    )
  } finally {
    carriesInFlight.delete(key)
  }
}
