import { resolve } from 'node:path'
import { carryWorkingTreeChanges } from '#shared/git/working-tree-carry/working-tree-change-carry'
import type { WorkingTreeCarryResult } from '#shared/git/working-tree-carry/working-tree-carry-result'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { gitOptionsForWorktree } from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { findExistingWorktreeSymlinkPaths } from '../../worktrees/content-paths/worktree-symlink-detection'
import { checkIgnoredPaths } from '../ignores/check-ignored-paths'
import { runWithGitReadCacheInvalidation } from '../git-read-cache-invalidation'
import {
  copyNodeWorkingTreeEntry,
  findNodeSymlinkedAncestor,
  isNodeStandaloneRepository,
  isNodeWorkingTreePathOccupied,
  sumNodeEntrySizes
} from './working-tree-change-carry-node-fs'

const carriesInFlight = new Set<string>()

export async function carryLocalWorkingTreeChanges(
  sourcePath: string,
  targetPath: string,
  options: GitRuntimeOptions,
  readSharedLinkPaths: () => Promise<readonly string[]>
): Promise<WorkingTreeCarryResult> {
  const key = resolve(targetPath)
  if (sourcePath === targetPath || carriesInFlight.has(key)) {
    return { ok: false, reason: 'target_dirty' }
  }
  carriesInFlight.add(key)
  let configuredLinks: Promise<readonly string[]> | undefined
  try {
    return await runWithGitReadCacheInvalidation(() =>
      carryWorkingTreeChanges(
        {
          git: async (args, cwd, stdin) =>
            (
              await gitExecFileAsync(args, {
                ...gitOptionsForWorktree(cwd, options),
                ...(stdin === undefined ? {} : { stdin })
              })
            ).stdout,
          findSharedLinks: async (root) =>
            findExistingWorktreeSymlinkPaths(
              root,
              await (configuredLinks ??= readSharedLinkPaths()),
              {
                wslDistro: options.wslDistro
              }
            ),
          findIgnored: (root, paths) => checkIgnoredPaths(root, paths, options),
          sumEntrySizes: sumNodeEntrySizes,
          copyEntry: copyNodeWorkingTreeEntry,
          isOccupied: isNodeWorkingTreePathOccupied,
          isStandaloneRepository: isNodeStandaloneRepository,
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
