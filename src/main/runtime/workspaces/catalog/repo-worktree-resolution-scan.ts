import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { listRegisteredWorktreeCatalog } from '../../../workspaces/catalog/worktree-catalog-scan-availability'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'

export type RuntimeWorktreeScanResult =
  | { ok: true; worktrees: GitWorktreeInfo[] }
  | {
      ok: false
      worktrees: GitWorktreeInfo[]
      trueEmpty?: boolean
      error?: unknown
      /** `worktrees` came from this repo's stored rows, so a fallback need not read them again. */
      storedRows?: true
      /** Changes kept overtaking the scan, and they may announce nothing themselves. */
      overtaken?: true
    }

/**
 * Runtime readers never treat an empty catalog as success; `trueEmpty` tells the shared owner it was confirmed.
 * A failure keeps Git's error: desktop readers join this flight and explain the failure from it.
 */
export async function scanLocalRepoWorktreesForResolution(
  repoPath: string,
  options: LocalProjectWorktreeGitOptions
): Promise<RuntimeWorktreeScanResult> {
  try {
    // Equivalent requests from other registrations of this path join one Git process.
    const worktrees = options.wslDistro
      ? await listRegisteredWorktreeCatalog(repoPath, options)
      : await listRegisteredWorktreeCatalog(repoPath)
    return worktrees.length > 0
      ? { ok: true, worktrees }
      : { ok: false, worktrees: [], trueEmpty: true }
  } catch (error) {
    return { ok: false, worktrees: [], error }
  }
}
