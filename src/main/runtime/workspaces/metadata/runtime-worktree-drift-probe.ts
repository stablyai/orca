import {
  getWorktreeExecutionHostId,
  isRepoOnCatalogHost
} from '#shared/execution-host/execution-host'
import { getDefaultBaseRefAsync as getBaseRefDefault } from '../../../git/refs/resolution/repo-default-base-ref'
import { getRecentDriftSubjects, getRemoteDrift } from '../../../git/remotes/repo-remote-queries'
import {
  getLocalProjectGitExecOptions,
  getLocalProjectWorktreeGitOptions
} from '../../../workspaces/execution-host/project-runtime-git-options'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RemoteTrackingBase } from '../../repositories/runtime-remote-fetch-controller'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import { readResolvedWorktreeRepo } from '../catalog/resolved-worktree-repo'

const DRIFT_PROBE_SUBJECT_LIMIT = 5

export async function probeRuntimeWorktreeDrift(args: {
  selector: string
  store: RuntimeStore | null
  resolveWorktree: (selector: string) => Promise<ResolvedWorktree>
  resolveRemoteTrackingBase: (
    repoPath: string,
    baseBranch: string,
    options: { wslDistro?: string }
  ) => Promise<RemoteTrackingBase | null>
  fetchRemote: (repoPath: string, remote: string, options: { wslDistro?: string }) => Promise<void>
}): Promise<{ base: string; behind: number; recentSubjects: string[] } | null> {
  const worktree = await args.resolveWorktree(args.selector)
  if (!args.store) {
    return null
  }
  const repo = readResolvedWorktreeRepo(args.store, worktree)
  if (!repo || !isRepoOnCatalogHost(repo)) {
    return null
  }
  const gitExecOptions = getLocalProjectGitExecOptions(args.store, repo)
  const worktreeGitOptions = getLocalProjectWorktreeGitOptions(args.store, repo)
  const meta = args.store.getWorktreeMetaForHost(
    worktree.id,
    getWorktreeExecutionHostId(worktree, repo)
  )
  const base =
    meta?.baseRef ||
    meta?.sparseBaseRef ||
    repo.worktreeBaseRef ||
    (await getBaseRefDefault(repo.path, worktreeGitOptions))
  if (!base) {
    return null
  }
  const remoteTrackingBase = await args.resolveRemoteTrackingBase(
    repo.path,
    base,
    worktreeGitOptions
  )
  if (!remoteTrackingBase) {
    return null
  }
  await args.fetchRemote(repo.path, remoteTrackingBase.remote, worktreeGitOptions)
  const drift = await getRemoteDrift(worktree.path, 'HEAD', base, gitExecOptions)
  if (!drift) {
    return null
  }
  const recentSubjects =
    drift.behind > 0
      ? await getRecentDriftSubjects(
          worktree.path,
          'HEAD',
          base,
          DRIFT_PROBE_SUBJECT_LIMIT,
          gitExecOptions
        )
      : []
  return { base, behind: drift.behind, recentSubjects }
}
