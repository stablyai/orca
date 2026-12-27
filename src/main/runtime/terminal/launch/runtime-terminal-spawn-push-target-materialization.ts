import { wslBridgeOfflineSubjectOfStartFolder } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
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
import type { WorktreePushTargetStore } from '../../../git/remotes/worktree-push-target-cleanup'
import type { ProjectRuntimeResolutionStore } from '../../../workspaces/execution-host/local-project-runtime-resolution'

type TerminalPushTargetStore = WorktreePushTargetStore & ProjectRuntimeResolutionStore

// Materialize deferred fork remotes before autonomous agent Git use (#17828); existing remotes cost one probe per spawn.
// Fire-and-forget so terminal startup never waits for remote add/fetch.
export function triggerTerminalSpawnPushTargetMaterialization(
  worktreePath: string,
  pushTarget: GitPushTarget | undefined,
  repo: Repo | null | undefined,
  store: TerminalPushTargetStore | null | undefined,
  repoId?: string,
  worktreeId?: string,
  { wslUserStart = false }: { wslUserStart?: boolean } = {}
): void {
  // A server's own `runtime:` stamp runs here too; only an `ssh:` row's git runs elsewhere.
  const hostId = repo ? getRepoExecutionHostId(repo) : LOCAL_EXECUTION_HOST_ID
  if (
    !pushTarget?.remoteUrl ||
    pushTarget.remoteCreated ||
    (repo && getRepoRoutingConnectionId(repo)) ||
    // This runs before the spawn is refused.
    wslBridgeOfflineSubjectOfStartFolder(worktreePath)
  ) {
    return
  }
  const gitOptions = localGitOptionsForTerminalSpawn(store, repo)
  const worktree = worktreeId ? hostWorktreeTarget({ id: worktreeId, hostId }) : undefined
  // A restore's spawn is no user act: a stopped distro skips it; remoteCreated stays false, so a later spawn retries.
  const blockedDistro = wslUserStart
    ? Promise.resolve(null)
    : blockedWslDistroForPath(worktreePath, gitOptions.wslDistro)
  void blockedDistro
    .then(async (blocked) => {
      if (blocked) {
        return
      }
      // Lazy: only deferred fork remotes need this.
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
}

/** A runtime launch's trigger: a read never prepares the push target, and only a user act may start a stopped distro. */
export function triggerWorktreeLaunchPushTargetMaterialization(
  worktree: Pick<Worktree, 'path' | 'pushTarget' | 'repoId' | 'id'>,
  repo: Repo | null | undefined,
  store: TerminalPushTargetStore | null | undefined,
  options: { wslUserAct?: boolean; readOnly?: boolean }
): void {
  triggerTerminalSpawnPushTargetMaterialization(
    worktree.path,
    options.readOnly ? undefined : worktree.pushTarget,
    repo,
    store,
    worktree.repoId,
    worktree.id,
    { wslUserStart: options.wslUserAct === true }
  )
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
