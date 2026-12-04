import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { resolveGitMetadataPath } from '../../../../shared/git/metadata/git-metadata-path'
import { canonicalWorktreePath } from '../../../git/worktrees/catalog/worktree-path-comparison'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { getErrorCode } from '../../../git/worktrees/worktree-operation-options'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { getLocalWorktreePathAccess } from '../../../workspaces/removal/local-worktree-filesystem'
import { readCheckoutMarkerIdentity } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import type { ProjectRuntimeResolutionStore } from '../../../workspaces/execution-host/local-project-runtime-resolution'

/** The owner scan names the stored row. Resolve the requested path on its filesystem only. */
export async function findCheckoutAlias(
  store: ProjectRuntimeResolutionStore,
  repo: Repo,
  path: string,
  worktrees: readonly GitWorktreeInfo[]
): Promise<string | undefined> {
  if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
    return undefined
  }
  const options = getLocalProjectWorktreeGitOptions(store, repo)
  const access = getLocalWorktreePathAccess(options, path)
  let physicalPath: string
  try {
    physicalPath = await access.realPath(path)
  } catch (error) {
    const code = getErrorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return undefined
    }
    throw error
  }
  const spell = (value: string) => normalizeRuntimePathForComparison(canonicalWorktreePath(value))
  const comparison = spell(resolveGitMetadataPath(path, physicalPath, options) ?? physicalPath)
  const folded = comparison.toLowerCase()
  const matches = worktrees.filter((row) => spell(row.path).toLowerCase() === folded)
  const exact = matches.find((row) => row.path === physicalPath)
  const candidate = exact ?? (matches.length === 1 ? matches[0] : undefined)
  if (!candidate) {
    return undefined
  }
  // Some filesystems retain input casing in realpath. Compare both markers before folding.
  const [requested, registered] = await Promise.all([
    readCheckoutMarkerIdentity(path, options),
    readCheckoutMarkerIdentity(candidate.path, options)
  ])
  return requested !== undefined && requested === registered ? candidate.path : undefined
}
