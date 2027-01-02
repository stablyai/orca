// Sweep all fork remotes with cleanup's shared predicates to reclaim leaks from legacy metadata or external worktree removal.
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { listWorktreesSharedStrictAllowingTrueEmpty } from '../worktrees/catalog/worktree-scan-cache'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  composeWorktreeId,
  getRepoIdFromWorktreeId,
  worktreeIdentityKey
} from '#shared/worktree/id'
import type { SavedPushTargets, WorktreeMeta } from '#shared/worktree/meta-types'
import { parseGitRemoteFetchUrls } from '#shared/git/remotes/git-remote-url-index'
import {
  cleanupUnusedWorktreePushTargetRemoteWithExec,
  listRepoPushTargets,
  hasBranchConfigUsingRemote,
  referencesPushTargetRemote,
  removeUnusedRemote,
  type GitRemoteExec,
  type WorktreePushTargetStore
} from './worktree-push-target-cleanup'

// Orca-shaped names only narrow candidates; provenance must independently prove ownership.
const ORCA_PR_REMOTE_NAME_PATTERN =
  /^pr-(?:head|[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)(?:-[0-9]{1,2})?$/

export function isOrcaGeneratedPrRemoteName(name: string): boolean {
  return ORCA_PR_REMOTE_NAME_PATTERN.test(name)
}

type PrRemoteCandidate = { name: string; url: string }

async function listPrRemoteCandidates(
  execGit: GitRemoteExec,
  repoPath: string
): Promise<PrRemoteCandidate[]> {
  let stdout: string
  try {
    ;({ stdout } = await execGit(['remote', '-v'], repoPath))
  } catch {
    return []
  }
  return [...parseGitRemoteFetchUrls(stdout)]
    .filter(([name]) => isOrcaGeneratedPrRemoteName(name))
    .map(([name, url]) => ({ name, url }))
}

type PushTargetRow = ReturnType<typeof listRepoPushTargets>[number]

// Aliases can protect a remote but cannot grant permission to prune one.
function createdOnHost({ alias, meta }: PushTargetRow, hostId: ExecutionHostId): boolean {
  return (
    !alias && (!meta.hostId || meta.hostId === hostId) && meta.pushTarget?.remoteCreated === true
  )
}

export async function reconcileOrphanedPrRemotesWithExec(
  repoPath: string,
  repoId: string,
  store: WorktreePushTargetStore,
  execGit: GitRemoteExec,
  liveWorktreePaths: readonly string[] | (() => Promise<readonly string[]>),
  {
    hostId = LOCAL_EXECUTION_HOST_ID,
    snapshot = listRepoPushTargets(store, repoId, hostId)
  }: {
    hostId?: ExecutionHostId
    snapshot?: PushTargetRow[]
  } = {}
): Promise<string[]> {
  let cachedKeys: Promise<ReadonlySet<string>> | undefined
  const getLiveWorktreeKeys = (): Promise<ReadonlySet<string>> => {
    cachedKeys ??= Promise.resolve(
      typeof liveWorktreePaths === 'function' ? liveWorktreePaths() : liveWorktreePaths
    ).then(
      (paths) => new Set(paths.map((path) => worktreeIdentityKey(composeWorktreeId(repoId, path))))
    )
    return cachedKeys
  }
  const reclaimed: string[] = []
  for (const remote of await listPrRemoteCandidates(execGit, repoPath)) {
    const target = { remoteName: remote.name, remoteUrl: remote.url }
    const references = ({ meta }: PushTargetRow) =>
      meta.pushTarget && referencesPushTargetRemote(meta.pushTarget, target)
    const initial = snapshot.filter(references)
    if (!initial.some((entry) => createdOnHost(entry, hostId))) {
      continue
    }
    const liveWorktreeKeys = await getLiveWorktreeKeys()
    if (initial.some(({ worktreeId }) => liveWorktreeKeys.has(worktreeIdentityKey(worktreeId)))) {
      continue
    }
    if (
      await hasBranchConfigUsingRemote(execGit, repoPath, target, { requireExistingBranch: true })
    ) {
      continue
    }
    // A locator migration can move an owner without replacing the metadata object.
    const stale = new Map<PushTargetRow['meta'], Set<string>>()
    for (const { meta, worktreeId } of initial) {
      const locators = stale.get(meta) ?? new Set<string>()
      locators.add(worktreeId)
      stale.set(meta, locators)
    }
    const unused = () => {
      const current = listRepoPushTargets(store, repoId, hostId).filter(references)
      return (
        current.some((entry) => createdOnHost(entry, hostId)) &&
        !current.some(
          ({ meta, worktreeId }) =>
            (!meta.hostId || meta.hostId === hostId) && !stale.get(meta)?.has(worktreeId)
        )
      )
    }
    if (await removeUnusedRemote(execGit, repoPath, remote.name, unused)) {
      reclaimed.push(remote.name)
    }
  }
  return reclaimed
}

// Rate-limit subprocess-heavy sweeps so removal bursts cannot repeat the same repo scan.
const RECONCILE_COOLDOWN_MS = 60 * 60 * 1000
const lastReconciledAtByRepoId = new Map<string, number>()

function shouldReconcileNow(repoId: string): boolean {
  const last = lastReconciledAtByRepoId.get(repoId)
  return last === undefined || Date.now() - last >= RECONCILE_COOLDOWN_MS
}

function logReclaimed(repoPath: string, reclaimed: string[]): void {
  if (reclaimed.length > 0) {
    console.log(
      `[worktrees] Reclaimed ${reclaimed.length} orphaned PR remote(s) in ${repoPath}: ${reclaimed.join(', ')}`
    )
  }
}

export function cleanupRemoteExec(gitOptions: { wslDistro?: string }): GitRemoteExec {
  return (args, cwd, canDispatch) =>
    gitExecFileAsync(args, { cwd, ...gitOptions, canDispatch, spawnOnWorkerThread: true })
}

async function listLiveWorktreePaths(
  repoPath: string,
  gitOptions: { wslDistro?: string }
): Promise<string[]> {
  const worktrees = await listWorktreesSharedStrictAllowingTrueEmpty(repoPath, {
    ...gitOptions,
    keepDistrosStopped: true
  })
  const unchecked = worktrees.find((worktree) => worktree.uncheckedInWslDistro)
  if (unchecked) {
    // Only Git's own listing may prove a worktree gone; the sweep runs again later.
    throw new Error(`${unchecked.path} may be in a WSL distro that is not running.`)
  }
  return worktrees.map((worktree) => worktree.path)
}

/** Best-effort, rate-limited sweep run alongside single-target cleanup (see call sites). */
export async function reconcileOrphanedPrRemotes(
  repoPath: string,
  repoId: string,
  store: WorktreePushTargetStore,
  gitOptions: { wslDistro?: string } = {},
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): Promise<void> {
  // Without Orca-created fork remote provenance for this repo, nothing can be reclaimed; skip Git scans.
  if (!shouldReconcileNow(repoId) || typeof store?.getAllWorktreeMeta !== 'function') {
    return
  }
  try {
    const snapshot = listRepoPushTargets(store, repoId, hostId)
    if (!snapshot.some((entry) => createdOnHost(entry, hostId))) {
      return
    }
    lastReconciledAtByRepoId.set(repoId, Date.now())
    logReclaimed(
      repoPath,
      await reconcileOrphanedPrRemotesWithExec(
        repoPath,
        repoId,
        store,
        cleanupRemoteExec(gitOptions),
        () => listLiveWorktreePaths(repoPath, gitOptions),
        { hostId, snapshot }
      )
    )
  } catch (error) {
    lastReconciledAtByRepoId.delete(repoId)
    console.warn(`[worktrees] Failed to reconcile orphaned PR remotes for ${repoPath}`, error)
  }
}

export async function cleanupUnusedWorktreePushTargetRemote(
  repoPath: string,
  removedWorktreeId: string,
  removed: (Pick<WorktreeMeta, 'instanceId'> & SavedPushTargets) | undefined,
  store: WorktreePushTargetStore,
  gitOptions: { wslDistro?: string } = {},
  preservedBranchHostId?: ExecutionHostId
): Promise<void> {
  for (const pushTarget of [removed?.pushTarget, ...(removed?.formerPushTargets ?? [])]) {
    try {
      await cleanupUnusedWorktreePushTargetRemoteWithExec(
        repoPath,
        removedWorktreeId,
        { instanceId: removed?.instanceId, pushTarget },
        store,
        cleanupRemoteExec(gitOptions),
        preservedBranchHostId
      )
    } catch (error) {
      console.warn(`[worktrees] Failed to clean up fork PR remote for ${removedWorktreeId}`, error)
    }
  }
  // Reclaim legacy/external-removal leaks asynchronously; per-repo rate limits bound subprocess cost.
  void reconcileOrphanedPrRemotes(
    repoPath,
    getRepoIdFromWorktreeId(removedWorktreeId),
    store,
    gitOptions,
    preservedBranchHostId
  )
}
