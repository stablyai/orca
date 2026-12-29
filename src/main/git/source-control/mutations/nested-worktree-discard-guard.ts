import { lstat, realpath } from 'node:fs/promises'
import * as path from 'node:path'
import {
  forEachWithConcurrency,
  mapWithConcurrency
} from '#shared/concurrency/map-with-concurrency'
import type { RefusedDiscard } from '#shared/source-control/listing/source-control-discard-all-sequence'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { ancestorDirectories } from '../../repositories/discovery/repo-git-marker-scan'
import { listWorktreesStrict } from '../../worktrees/catalog/worktree-listing'
import { canonicalWorktreePath } from '../../worktrees/catalog/worktree-path-comparison'
import { gitReportedPath } from '../git-pathspec'
import { ignoreAbsence, worktreeHostPaths } from './tracked-restore-guard'

const GUARD_CONCURRENCY = 16

/** Only explicit directory rows may be cleaned recursively, and never over another worktree. */
export async function findUntrackedDiscardRefusals(
  worktreePath: string,
  filePaths: readonly string[],
  options: GitRuntimeOptions
): Promise<RefusedDiscard[]> {
  const { toHostPath } = worktreeHostPaths(worktreePath, options)
  const folders = new Map<string, string>()
  const refused: RefusedDiscard[] = []
  await forEachWithConcurrency(filePaths, GUARD_CONCURRENCY, async (filePath) => {
    const hostPath = toHostPath(gitReportedPath(filePath, worktreePath, options))
    // Discarding a symlink to a worktree removes only the link.
    if ((await lstat(hostPath).catch(ignoreAbsence))?.isDirectory()) {
      if (!filePath.endsWith('/')) {
        refused.push({
          path: filePath,
          reason: `Cannot discard "${filePath}" because it is now a folder. Refresh and select its contents.`
        })
        return
      }
      folders.set(filePath, canonicalWorktreePath(await realpath(hostPath)))
    }
  })
  if (folders.size === 0) {
    return refused
  }
  const listed = await listWorktreesStrict(worktreePath, {
    ...options,
    includeCreatePreparations: true
  })
  const selectedFolders = new Set(folders.values())
  const holders = await mapWithConcurrency(listed, GUARD_CONCURRENCY, async (worktree) => {
    const realPath = await realpath(worktree.path).catch(() => worktree.path)
    const holdingFolders = ancestorDirectories(canonicalWorktreePath(realPath)).filter((folder) =>
      selectedFolders.has(folder)
    )
    if (holdingFolders.length === 0) {
      return []
    }
    // Git keeps listing a worktree whose folder was deleted, or replaced by files or a clone.
    const marker = await lstat(path.join(realPath, '.git')).catch(ignoreAbsence)
    return marker && (worktree.isMainWorktree || !marker.isDirectory())
      ? holdingFolders.map((folder) => [folder, worktree.path] as const)
      : []
  })
  const worktreeByFolder = new Map(holders.flat())
  for (const [filePath, folder] of folders) {
    const heldWorktree = worktreeByFolder.get(folder)
    if (heldWorktree !== undefined) {
      refused.push({
        path: filePath,
        reason: `Cannot discard "${filePath}" because a Git worktree is checked out at "${heldWorktree}". Remove that worktree first.`
      })
    }
  }
  return refused
}
