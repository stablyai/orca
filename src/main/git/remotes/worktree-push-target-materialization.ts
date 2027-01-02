import { fetchDespiteSubmoduleFailure } from '#shared/git/fetch/git-fetch-submodule-failure'
import type { GitPushTarget } from '#shared/worktree/types'
import { isGitHubHostAuthenticated } from '../../github/repositories/github-enterprise-repository'
import { validateGitPushTarget } from './push-target-validation'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  sameGitHubRemoteUrl,
  type GitRemoteExec,
  type WorktreePushTargetStore
} from './worktree-push-target-cleanup'
import {
  prepareWorktreePushTargetWithExec,
  remoteAlreadyMatchesUrl,
  restoreUpstreamAfterMaterialize,
  trackReusedForkBranch
} from './worktree-push-target-setup'
import {
  buildNarrowForkFetchRefspec,
  forkRemoteTrackingRefExists
} from '../refs/fork-remotes/fork-remote-refspec'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { findEnclosingGitDir } from '../source-control/resolve-git-dir'
import { migrateForkRemoteRefspecs } from './worktree-push-target-refspec-migration'
import { isWslMoveWorktreeBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import type { HostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { readAllWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'

// Bound network fetches so Windows credential-manager GUI hangs cannot wedge a push target (STA-1292).
const DEFERRED_PUSH_TARGET_FETCH_TIMEOUT_MS = 60_000
const forkRemoteSetupQueues = new Map<string, Promise<void>>()

/** One fork-remote setup at a time per repository: linked worktrees share one config file, and a failed setup removes its remote. */
async function queueForkRemoteSetup<T>(
  repoPath: string,
  gitOptions: { wslDistro?: string },
  setup: () => Promise<T>
): Promise<T> {
  const git = await findEnclosingGitDir(repoPath, gitOptions)
  return runKeyedSerializedOperation(forkRemoteSetupQueues, git?.commonDir ?? repoPath, setup)
}

export function prepareWorktreePushTarget(
  ...args: Parameters<typeof prepareQueuedWorktreePushTarget>
): Promise<GitPushTarget> {
  return queueForkRemoteSetup(args[0], args[4] ?? {}, () =>
    prepareQueuedWorktreePushTarget(...args)
  )
}

async function prepareQueuedWorktreePushTarget(
  repoPath: string,
  target: GitPushTarget,
  store?: WorktreePushTargetStore | null,
  repoId?: string,
  gitOptions: { wslDistro?: string } = {},
  // Ownership evidence comes only from the host this git runs on.
  hostId?: ExecutionHostId
): Promise<GitPushTarget> {
  await validateGitPushTarget(repoPath, target, gitOptions)
  const prepared = await prepareWorktreePushTargetWithExec(
    // Bound only network fetch; local remote/config probes retain normal untimed behavior.
    (args, cwd) =>
      gitExecFileAsync(args, {
        cwd,
        ...gitOptions,
        ...(args[0] === 'fetch' ? { timeout: DEFERRED_PUSH_TARGET_FETCH_TIMEOUT_MS } : {})
      }),
    repoPath,
    target,
    (existingRemote) =>
      store
        ? isPushTargetRemoteCreatedByKnownWorktree(
            store,
            { ...target, remoteName: existingRemote },
            repoId,
            hostId
          )
        : false,
    (host) => isGitHubHostAuthenticated(host, repoPath, null, gitOptions)
  )
  // Narrow legacy fork remotes opportunistically without adding migration latency to creation.
  if (store && repoId) {
    void queueForkRemoteSetup(repoPath, gitOptions, () =>
      migrateForkRemoteRefspecs(repoPath, repoId, store, gitOptions)
    )
  }
  return prepared
}

export async function materializeWorktreePushTargetRemote(
  repoPath: string,
  target: GitPushTarget,
  store?: WorktreePushTargetStore | null,
  repoId?: string,
  gitOptions: { wslDistro?: string } = {},
  worktree?: HostWorktreeTarget
): Promise<GitPushTarget> {
  if (!target.remoteUrl || target.remoteCreated) {
    return target
  }
  const execGit: GitRemoteExec = (args, cwd) => gitExecFileAsync(args, { cwd, ...gitOptions })
  const { remoteName, remoteUrl } = target
  return queueForkRemoteSetup(repoPath, gitOptions, async () => {
    if (await remoteAlreadyMatchesUrl(execGit, repoPath, remoteName, remoteUrl)) {
      return adoptExistingForkRemoteForBranch(
        execGit,
        repoPath,
        target,
        gitOptions,
        store,
        repoId,
        worktree
      )
    }
    const prepared = await restoreUpstreamAfterMaterialize(
      execGit,
      repoPath,
      await prepareQueuedWorktreePushTarget(
        repoPath,
        target,
        store,
        repoId,
        gitOptions,
        worktree?.hostId
      )
    )
    persistMaterializedPushTargetIfChanged(store, worktree, prepared, remoteName)
    return prepared
  })
}

// Remote reuse still needs this branch's refspec, tracking ref and upstream, including after the initial materialization.
async function adoptExistingForkRemoteForBranch(
  execGit: GitRemoteExec,
  repoPath: string,
  target: GitPushTarget,
  gitOptions: { wslDistro?: string },
  store: WorktreePushTargetStore | null | undefined,
  repoId: string | undefined,
  worktree: HostWorktreeTarget | undefined
): Promise<GitPushTarget> {
  await trackReusedForkBranch(execGit, repoPath, target.remoteName, target.branchName)
  // Config widening imports no refs; fetch missing tracking refs before upstream assignment while repeat calls stay local.
  if (
    !(await forkRemoteTrackingRefExists(execGit, repoPath, target.remoteName, target.branchName))
  ) {
    // Bound this network fetch like the full-mint path.
    await fetchDespiteSubmoduleFailure(
      [
        'fetch',
        '--no-tags',
        target.remoteName,
        buildNarrowForkFetchRefspec(target.remoteName, target.branchName)
      ],
      (args) =>
        gitExecFileAsync(args, {
          cwd: repoPath,
          ...gitOptions,
          timeout: DEFERRED_PUSH_TARGET_FETCH_TIMEOUT_MS
        })
    )
  }
  const restored = await restoreUpstreamAfterMaterialize(execGit, repoPath, target)
  // Persist inherited Orca ownership for orphan cleanup; derive repo ID because IPC and runtime callers supply different context.
  const ownerRepoId = repoId ?? (worktree ? getRepoIdFromWorktreeId(worktree.id) : undefined)
  const owned =
    store !== undefined &&
    ownerRepoId !== undefined &&
    // SAFETY: Legacy null keeps this branch's original failure rather than introducing a fallback.
    isPushTargetRemoteCreatedByKnownWorktree(store!, restored, ownerRepoId, worktree?.hostId)
  const adopted = owned ? { ...restored, remoteCreated: true } : restored
  persistMaterializedPushTargetIfChanged(store, worktree, adopted, target.remoteName)
  return adopted
}

// Deferred creation bypasses create-time metadata writes; persist ownership or reused remote names for cleanup and status.
function persistMaterializedPushTargetIfChanged(
  store: WorktreePushTargetStore | null | undefined,
  worktree: HostWorktreeTarget | undefined,
  target: GitPushTarget,
  originalRemoteName?: string
): void {
  const remoteRenamed = originalRemoteName !== undefined && target.remoteName !== originalRemoteName
  if ((!target.remoteCreated && !remoteRenamed) || !worktree || !store?.setWorktreeMeta) {
    return
  }
  const repoId = getRepoIdFromWorktreeId(worktree.id)
  const repos = store.getRepos?.()
  // A copy whose repo this host no longer has gets no new row.
  if (
    repos &&
    !repos.some((repo) => repo.id === repoId && getRepoExecutionHostId(repo) === worktree.hostId)
  ) {
    return
  }
  // Bookkeeping incidental to the push: a project a WSL move is taking skips it, not the push.
  if (isWslMoveWorktreeBlocked(worktree.id, worktree.hostId)) {
    return
  }
  store.setWorktreeMeta(worktree, { pushTarget: target })
}

function isPushTargetRemoteCreatedByKnownWorktree(
  store: WorktreePushTargetStore,
  target: GitPushTarget,
  repoId?: string,
  // A same-id twin's remote on another host proves nothing about this host's remote.
  hostId?: ExecutionHostId
): boolean {
  const rows = hostId ? readAllWorktreeMetaForHost(store, hostId) : store.getAllWorktreeMeta()
  return Object.entries(rows).some(([worktreeId, meta]) => {
    if (repoId && getRepoIdFromWorktreeId(worktreeId) !== repoId) {
      return false
    }
    const created = meta.pushTarget
    // A URL match alone could claim a remote the user added for the same fork.
    return Boolean(
      created?.remoteCreated &&
      created.remoteName === target.remoteName &&
      created.remoteUrl &&
      target.remoteUrl &&
      sameGitHubRemoteUrl(created.remoteUrl, target.remoteUrl)
    )
  })
}
