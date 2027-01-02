import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import type { GitPushTarget, Worktree } from '#shared/worktree/types'
import type { Repo } from '#shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import type { Store } from '../../../persistence/loading-store/store'
import { isWslMoveWorktreeBlocked } from '../../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import type { WorktreePushTargetStore } from '../../../git/remotes/worktree-push-target-cleanup'
import type { ProjectRuntimeResolutionStore } from '../../../workspaces/execution-host/local-project-runtime-resolution'

type TerminalPushTargetStore = WorktreePushTargetStore & ProjectRuntimeResolutionStore

/**
 * Points the branch at its fork, then adds the fork's remote (#17828). The result covers only the first,
 * local part, so a start never waits for the network; without a fork there is nothing to wait for.
 */
export function triggerTerminalSpawnPushTargetMaterialization(
  worktreePath: string,
  pushTarget: GitPushTarget | undefined,
  repo: Repo | null | undefined,
  store: TerminalPushTargetStore | null | undefined,
  repoId?: string,
  worktreeId?: string,
  {
    wslUserStart = false,
    review
  }: { wslUserStart?: boolean; review?: Pick<Worktree, 'linkedPR' | 'linkedGitLabMR'> } = {}
): Promise<void> | undefined {
  // A server's own `runtime:` stamp runs here too; only an `ssh:` row's git runs elsewhere.
  const hostId = repo ? getRepoExecutionHostId(repo) : LOCAL_EXECUTION_HOST_ID
  if (!pushTarget?.remoteUrl || (repo && getRepoRoutingConnectionId(repo))) {
    return undefined
  }
  const gitOptions = localGitOptionsForTerminalSpawn(store, repo)
  const worktree = worktreeId ? hostWorktreeTarget({ id: worktreeId, hostId }) : undefined
  // A restore's spawn is no user act: a stopped distro skips it; remoteCreated stays false, so a later spawn retries.
  const blockedDistro = wslUserStart
    ? Promise.resolve(null)
    : blockedWslDistroForPath(worktreePath, gitOptions.wslDistro)
  const routed = blockedDistro.then(async (blocked) => {
    if (blocked) {
      return false
    }
    // Lazy: only fork workspaces need this.
    const [{ routeWorktreePushToFork }, { resolveRuntimeGitLabIssueSourceRemote }] =
      await Promise.all([
        import('../../../git/remotes/worktree-fork-push-route'),
        import('../../integrations/gitlab/runtime-gitlab-issue-source-remote')
      ])
    // The remote can be gone again even when it was added before.
    await routeWorktreePushToFork(worktreePath, pushTarget, {
      repo,
      gitOptions,
      review,
      findMergeRequestRemote: resolveRuntimeGitLabIssueSourceRemote
    })
    return true
  })
  void routed
    .then(async (ready) => {
      if (!ready || pushTarget.remoteCreated) {
        return
      }
      const { materializeWorktreePushTargetRemote } =
        await import('../../../git/remotes/worktree-push-target-materialization')
      await materializeWorktreePushTargetRemote(
        worktreePath,
        pushTarget,
        store,
        repoId,
        gitOptions,
        worktree
      )
    })
    .catch((error: unknown) => {
      console.warn(
        `[terminal-spawn] failed to materialize push target remote for ${worktreePath}:`,
        error
      )
    })
  return routed.then(
    () => undefined,
    () => undefined
  )
}

/** A runtime launch's trigger: a read never prepares the push target, and only a user act may start a stopped distro. */
export function triggerWorktreeLaunchPushTargetMaterialization(
  worktree: Pick<Worktree, 'path' | 'pushTarget' | 'repoId' | 'id' | 'linkedPR' | 'linkedGitLabMR'>,
  repo: Repo | null | undefined,
  store: TerminalPushTargetStore | null | undefined,
  options: { wslUserAct?: boolean; readOnly?: boolean }
): Promise<void> | undefined {
  return triggerTerminalSpawnPushTargetMaterialization(
    worktree.path,
    options.readOnly ? undefined : worktree.pushTarget,
    repo,
    store,
    worktree.repoId,
    worktree.id,
    { wslUserStart: options.wslUserAct === true, review: worktree }
  )
}

/** The trigger for a caller that has only a workspace id: a GUI terminal or a chat on this machine. */
export function triggerLocalWorktreePushTargetMaterialization(
  worktreeId: string,
  store: TerminalPushTargetStore & Pick<Store, 'getWorktreeMetaForHost' | 'getRepos' | 'getRepo'>,
  options: { wslUserStart: boolean }
): Promise<void> | undefined {
  const parsed = splitWorktreeIdForFilesystem(worktreeId)
  if (!parsed) {
    return undefined
  }
  // Failed lookups must not turn this best-effort hook into a spawn failure.
  try {
    // Host-qualified reads can migrate legacy rows; leave moving WSL rows frozen.
    if (isWslMoveWorktreeBlocked(worktreeId, LOCAL_EXECUTION_HOST_ID)) {
      return undefined
    }
    // Same-ID twins on another host have independent push targets.
    const meta = store.getWorktreeMetaForHost(worktreeId, LOCAL_EXECUTION_HOST_ID)
    const repo =
      store
        .getRepos()
        .find(
          (candidate) =>
            candidate.id === parsed.repoId &&
            getRepoExecutionHostId(candidate) === LOCAL_EXECUTION_HOST_ID
        ) ??
      store.getRepo(parsed.repoId) ??
      null
    return triggerTerminalSpawnPushTargetMaterialization(
      parsed.worktreePath,
      meta?.pushTarget,
      repo,
      store,
      parsed.repoId,
      worktreeId,
      { ...options, review: meta }
    )
  } catch (error) {
    console.warn(
      `[terminal-spawn] failed to trigger push target materialization for ${worktreeId}:`,
      error
    )
    return undefined
  }
}

function localGitOptionsForTerminalSpawn(
  store: ProjectRuntimeResolutionStore | null | undefined,
  repo: Repo | null | undefined
): { wslDistro?: string } {
  if (!store || !repo) {
    return {}
  }
  try {
    // Use the terminal's WSL distro for remote mutation; repair-required runtime failures fall back to host Git rather than crash spawn.
    return getLocalProjectWorktreeGitOptions(store, repo)
  } catch (error) {
    console.warn(`[terminal-spawn] failed to resolve local git options for ${repo.path}:`, error)
    return {}
  }
}
