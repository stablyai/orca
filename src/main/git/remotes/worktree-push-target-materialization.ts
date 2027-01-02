import { fetchDespiteSubmoduleFailure } from '#shared/git/fetch/git-fetch-submodule-failure'
import type { GitPushTarget } from '#shared/worktree/types'
import { isGitHubHostAuthenticated } from '../../github/repositories/github-enterprise-repository'
import { hasStoredGlabLogin } from '../../gitlab/projects/glab-remote-host-login'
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
  trackReusedForkBranch,
  type ForkRemoteConfigQueue
} from './worktree-push-target-setup'
import {
  buildNarrowForkFetchRefspec,
  forkRemoteTrackingRefExists
} from '../refs/fork-remotes/fork-remote-refspec'
import { dedupeInFlightRun } from '#shared/concurrency/in-flight-run-dedupe'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { findEnclosingGitDir } from '../source-control/resolve-git-dir'
import { migrateForkRemoteRefspecs } from './worktree-push-target-refspec-migration'
import { isWslMoveWorktreeBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import type { HostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { readAllWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'

// Bound network fetches so Windows credential-manager GUI hangs cannot wedge a push target (STA-1292).
const DEFERRED_PUSH_TARGET_FETCH_TIMEOUT_MS = 60_000
// Coalesce spawn/sync materialization so competing remote adds cannot strand duplicates.
const worktreePushTargetMaterializeInflight = new Map<string, Promise<GitPushTarget>>()
const forkBranchFetchInflight = new Map<string, Promise<void>>()

// Linked worktrees share one config file, so its writes take turns. Fetches stay outside: a hung one must not hold up siblings.
const forkRemoteConfigQueues = new Map<string, Promise<void>>()

async function resolveForkRemoteConfigKey(
  repoPath: string,
  gitOptions: { wslDistro?: string }
): Promise<string> {
  return (await findEnclosingGitDir(repoPath, gitOptions))?.commonDir ?? repoPath
}

function forkRemoteConfigQueue(configKey: string): ForkRemoteConfigQueue {
  return (write) => runKeyedSerializedOperation(forkRemoteConfigQueues, configKey, write)
}

export async function forkRemoteConfigQueueFor(
  repoPath: string,
  gitOptions: { wslDistro?: string }
): Promise<ForkRemoteConfigQueue> {
  return forkRemoteConfigQueue(await resolveForkRemoteConfigKey(repoPath, gitOptions))
}

// Bound only network fetch; local remote/config probes retain normal untimed behavior.
function forkRemoteGitExec(gitOptions: { wslDistro?: string }): GitRemoteExec {
  return (args, cwd) =>
    gitExecFileAsync(args, {
      cwd,
      ...gitOptions,
      ...(args[0] === 'fetch' ? { timeout: DEFERRED_PUSH_TARGET_FETCH_TIMEOUT_MS } : {})
    })
}

export async function prepareWorktreePushTarget(
  repoPath: string,
  target: GitPushTarget,
  store?: WorktreePushTargetStore | null,
  repoId?: string,
  gitOptions: { wslDistro?: string } = {},
  // Ownership evidence comes only from the host this git runs on.
  hostId?: ExecutionHostId
): Promise<GitPushTarget> {
  await validateGitPushTarget(repoPath, target, gitOptions)
  const queueConfig = await forkRemoteConfigQueueFor(repoPath, gitOptions)
  const prepared = await prepareWorktreePushTargetWithExec(
    forkRemoteGitExec(gitOptions),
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
    async (host) =>
      (await isGitHubHostAuthenticated(host, repoPath, null, gitOptions)) ||
      hasStoredGlabLogin(host, repoPath, null, gitOptions),
    queueConfig
  )
  // Narrow legacy fork remotes opportunistically without adding migration latency to creation.
  if (store && repoId) {
    void migrateForkRemoteRefspecs(repoPath, repoId, store, gitOptions, queueConfig)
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
  const execGit = forkRemoteGitExec(gitOptions)
  const { remoteName, branchName, remoteUrl } = target
  const configKey = await resolveForkRemoteConfigKey(repoPath, gitOptions)
  const queueConfig = forkRemoteConfigQueue(configKey)
  const reused = await queueConfig(async () => {
    if (!(await remoteAlreadyMatchesUrl(execGit, repoPath, remoteName, remoteUrl))) {
      return false
    }
    await trackReusedForkBranch(execGit, repoPath, remoteName, branchName)
    return true
  })
  // Two forks can share a preferred remote name.
  const key = `${configKey}::${remoteUrl}::${remoteName}::${branchName}`
  const existing = worktreePushTargetMaterializeInflight.get(key)
  if (existing) {
    // Join even when the remote already exists: a failed mint rolls it back, so its error must reach this caller.
    await existing
    return materializeWorktreePushTargetRemote(
      repoPath,
      target,
      store,
      repoId,
      gitOptions,
      worktree
    )
  }
  if (reused) {
    await dedupeInFlightRun(forkBranchFetchInflight, key, () =>
      fetchMissingForkBranch(execGit, repoPath, target)
    )
    return adoptExistingForkRemoteForBranch(
      execGit,
      repoPath,
      target,
      store,
      repoId,
      worktree,
      queueConfig
    )
  }
  const promise = prepareWorktreePushTarget(
    repoPath,
    target,
    store,
    repoId,
    gitOptions,
    worktree?.hostId
  )
    .then((prepared) =>
      queueConfig(() => restoreUpstreamAfterMaterialize(execGit, repoPath, prepared))
    )
    .then((prepared) => {
      persistMaterializedPushTargetIfChanged(store, worktree, prepared, remoteName)
      return prepared
    })
    .finally(() => {
      if (worktreePushTargetMaterializeInflight.get(key) === promise) {
        worktreePushTargetMaterializeInflight.delete(key)
      }
    })
  worktreePushTargetMaterializeInflight.set(key, promise)
  return promise
}

// Config widening imports no refs; fetch missing tracking refs before upstream assignment while repeat calls stay local.
async function fetchMissingForkBranch(
  execGit: GitRemoteExec,
  repoPath: string,
  { remoteName, branchName }: GitPushTarget
): Promise<void> {
  if (!(await forkRemoteTrackingRefExists(execGit, repoPath, remoteName, branchName))) {
    await fetchDespiteSubmoduleFailure(
      ['fetch', '--no-tags', remoteName, buildNarrowForkFetchRefspec(remoteName, branchName)],
      (args) => execGit(args, repoPath)
    )
  }
}

// Remote reuse still needs this branch's refspec, tracking ref and upstream, including after the initial materialization.
async function adoptExistingForkRemoteForBranch(
  execGit: GitRemoteExec,
  repoPath: string,
  target: GitPushTarget,
  store: WorktreePushTargetStore | null | undefined,
  repoId: string | undefined,
  worktree: HostWorktreeTarget | undefined,
  queueConfig: ForkRemoteConfigQueue
): Promise<GitPushTarget> {
  const restored = await queueConfig(() =>
    restoreUpstreamAfterMaterialize(execGit, repoPath, target)
  )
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
