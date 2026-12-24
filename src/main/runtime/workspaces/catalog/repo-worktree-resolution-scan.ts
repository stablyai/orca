import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { listRegisteredWorktreeCatalog } from '../../../workspaces/catalog/worktree-catalog-scan-availability'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'

export type RuntimeWorktreeScanOptions = {
  claimsHygiene?: boolean
  observationOnly?: boolean
  /** Require a fresh probe or Git listing before acting on a registration. */
  verifyNow?: boolean
}

export type RuntimeWorktreeScanResult =
  | { ok: true; worktrees: GitWorktreeInfo[] }
  | {
      ok: false
      worktrees: GitWorktreeInfo[]
      trueEmpty?: boolean
      error?: unknown
      /** `worktrees` came from this repo's stored rows, so a fallback need not read them again. */
      storedRows?: true
    }

/**
 * Runtime readers never treat an empty catalog as success; `trueEmpty` tells the shared owner it was confirmed.
 * A failure keeps Git's error: desktop readers join this flight and explain the failure from it.
 */
export async function scanLocalRepoWorktreesForResolution(
  repoPath: string,
  options: LocalProjectWorktreeGitOptions,
  verifyNow = false
): Promise<RuntimeWorktreeScanResult> {
  try {
    const worktrees = await listRegisteredWorktreeCatalog(repoPath, options, verifyNow)
    return worktrees.length > 0
      ? { ok: true, worktrees }
      : { ok: false, worktrees: [], trueEmpty: true }
  } catch (error) {
    return { ok: false, worktrees: [], error }
  }
}
