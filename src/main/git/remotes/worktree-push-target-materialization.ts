import { fetchDespiteSubmoduleFailure } from '#shared/git/fetch/git-fetch-submodule-failure'
import type { GitPushTarget } from '#shared/worktree/types'
import { isGitHubHostAuthenticated } from '../../github/repositories/github-enterprise-repository'
import { recoverLegacyForkRemoteName } from '../../github/repositories/github-fork-remote-name'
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
import { migrateForkRemoteRefspecs } from './worktree-push-target-refspec-migration'
import { isWslMoveWorktreeBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import type { HostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { readAllWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'

// Bound network fetches so Windows credential-manager GUI hangs cannot wedge a push target (STA-1292).
const DEFERRED_PUSH_TARGET_FETCH_TIMEOUT_MS = 60_000
// Coalesce spawn/sync materialization so competing remote adds cannot strand duplicates.
const worktreePushTargetMaterializeInflight = new Map<string, Promise<GitPushTarget>>()

function worktreePushTargetMaterializeKey(repoPath: string, remoteName: string): string {
  return `${repoPath}::${remoteName}`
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
  target = recoverLegacyForkRemoteName(target)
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
    void migrateForkRemoteRefspecs(repoPath, repoId, store, gitOptions)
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
  if (await remoteAlreadyMatchesUrl(execGit, repoPath, target.remoteName, target.remoteUrl)) {
    return runForkRemoteAdoption(repoPath, target, () =>
      adoptExistingForkRemoteForBranch(
        execGit,
        repoPath,
        target,
        gitOptions,
        store,
        repoId,
        worktree
      )
    )
  }
  // Coalesce legacy and fresh targets for the same fork, keeping the stored name for persistence.
  const pending = recoverLegacyForkRemoteName(target)
  const key = worktreePushTargetMaterializeKey(repoPath, pending.remoteName)
  const existing = worktreePushTargetMaterializeInflight.get(key)
  if (existing) {
    // Join the remote mint, then adopt this caller's branch; failed mints roll back, so propagate rather than writing ghost config.
    const { remoteName } = await existing
    const reused = { ...pending, remoteName }
    return runForkRemoteAdoption(repoPath, reused, () =>
      adoptExistingForkRemoteForBranch(
        execGit,
        repoPath,
        reused,
        gitOptions,
        store,
        repoId,
        worktree,
        target.remoteName
      )
    )
  }
  const promise = prepareWorktreePushTarget(
    repoPath,
    pending,
    store,
    repoId,
    gitOptions,
    worktree?.hostId
  )
    .then((prepared) => restoreUpstreamAfterMaterialize(execGit, repoPath, prepared))
    .then((prepared) => {
      persistMaterializedPushTargetIfChanged(store, worktree, prepared, target.remoteName)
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

// Remote reuse still needs this branch's refspec, tracking ref and upstream, including after the initial materialization.
async function adoptExistingForkRemoteForBranch(
  execGit: GitRemoteExec,
  repoPath: string,
  target: GitPushTarget,
  gitOptions: { wslDistro?: string },
  store: WorktreePushTargetStore | null | undefined,
  repoId: string | undefined,
  worktree: HostWorktreeTarget | undefined,
  originalRemoteName = target.remoteName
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
  persistMaterializedPushTargetIfChanged(store, worktree, adopted, originalRemoteName)
  return adopted
}

// Serialize per-remote adoption: concurrent git config writes can fail locks or duplicate refspecs.
const forkRemoteAdoptionQueue = new Map<string, Promise<unknown>>()

function runForkRemoteAdoption<T>(
  repoPath: string,
  target: GitPushTarget,
  run: () => Promise<T>
): Promise<T> {
  const key = worktreePushTargetMaterializeKey(repoPath, target.remoteName)
  const previous = forkRemoteAdoptionQueue.get(key)
  const next = previous ? previous.then(run, run) : run()
  const settled = next.then(
    () => undefined,
    () => undefined
  )
  forkRemoteAdoptionQueue.set(key, settled)
  void settled.finally(() => {
    if (forkRemoteAdoptionQueue.get(key) === settled) {
      forkRemoteAdoptionQueue.delete(key)
    }
  })
  return next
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
