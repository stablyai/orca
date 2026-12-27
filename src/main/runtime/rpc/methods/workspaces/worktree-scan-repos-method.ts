import { createHash } from 'node:crypto'
import { defineMethod } from '../../core'
import { WorktreeScanRepos } from '#shared/rpc-contract/workspaces/worktree-query-params'
import {
  scanWorkspaceRepos,
  type ScannedWorkspaceRepo
} from '../../../../git/repos/workspace-repo-scan'
import { SshHostNotServedError } from '../../../../providers/ssh-host-not-served-error'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'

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
  callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
  params: WorktreeScanRepos,
  handler: async (params, { runtime }) => {
    const worktree = await runtime.showManagedWorktree(params.worktree)
    // The scan reads this machine's filesystem; a row another host owns must not be scanned here,
    // even when the selector resolved it through the metadata fallback.
    if (worktree.hostId !== undefined && worktree.hostId !== LOCAL_EXECUTION_HOST_ID) {
      throw new SshHostNotServedError(worktree.hostId)
    }
    const repos = await scanWorkspaceRepos(worktree.path)
    return { repos, revision: scanRevision(repos) }
  }
})

/** A fingerprint of the scan answer, so a panel can tell "same repositories" from "changed". */
function scanRevision(repos: readonly ScannedWorkspaceRepo[]): string {
  const digest = createHash('sha256')
  for (const repo of repos) {
    digest.update(
      `${repo.relPath}\u0000${repo.name}\u0000${repo.branch ?? ''}\u0000${repo.head ?? ''}\u0000`
    )
  }
  return digest.digest('hex').slice(0, 32)
}
