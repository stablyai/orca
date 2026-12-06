import { createHash } from 'node:crypto'
import { defineMethod } from '../../core'
import { WorktreeScanRepos } from '../../../../../shared/rpc-contract/workspaces/worktree-query-params'
import { scanWorkspaceRepos } from '../../../../git/repos/workspace-repo-scan'

/**
 * `worktree.scanGitRepos`: the repositories inside a workspace, read on the host that owns it.
 *
 * Why a runtime method rather than a plugin-only helper: a plugin's worker cannot read a workspace
 * on another machine, and a paired client forwards runtime methods to the server that owns the row
 * (`callRuntimeEnvironment`). One method name therefore answers the same question for a local, an
 * SSH-owned and a paired workspace (plan DP-20261129-09 REQ-001/REQ-005).
 *
 * The scan is filesystem-only and read-only: no git subprocess, no cache.
 */
export const WORKTREE_SCAN_REPOS_METHOD = defineMethod({
  name: 'worktree.scanGitRepos',
  permission: 'workspace',
  share: 'not-shared',
  params: WorktreeScanRepos,
  handler: async (params, { runtime }) => {
    const worktree = await runtime.showManagedWorktree(params.worktree)
    const repos = await scanWorkspaceRepos(worktree.path)
    return { repos, revision: scanRevision(repos) }
  }
})

/** A fingerprint of the scan answer, so a panel can tell "same repositories" from "changed". */
function scanRevision(
  repos: readonly { relPath: string; branch: string | null; head: string | null }[]
): string {
  const digest = createHash('sha256')
  for (const repo of repos) {
    digest.update(`${repo.relPath}\u0000${repo.branch ?? ''}\u0000${repo.head ?? ''}\u0000`)
  }
  return digest.digest('hex').slice(0, 32)
}
