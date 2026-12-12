// Sweep all fork remotes with cleanup's shared predicates to reclaim leaks from legacy metadata or external worktree removal.

// Sweep all fork remotes with cleanup's shared predicates to reclaim leaks from legacy metadata or external worktree removal.
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { listWorktreesSharedStrictAllowingTrueEmpty } from '../worktrees/catalog/worktree-scan-cache'
import type { GitPushTarget } from '../../../shared/worktree/types'
import { WORKTREE_ID_SEPARATOR } from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { getRepoIdFromWorktreeId, worktreeIdentityKey } from '../../../shared/worktree/id'
import { parseGitRemoteFetchUrls } from '../../../shared/git/remotes/git-remote-url-index'
import {
  findWorktreeMetaReferencingRemote,
  hasBranchConfigUsingRemote,
  listBranchRemoteConfig,
  listExistingLocalBranches,
  type BranchRemoteConfigEntry,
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

async function shouldReclaimPrRemote(
  execGit: GitRemoteExec,
  repoPath: string,
  repoId: string,
  store: WorktreePushTargetStore,
  remote: PrRemoteCandidate,
  getLiveWorktreeKeys: () => Promise<ReadonlySet<string>>,
  getBranchRemoteConfig: () => Promise<readonly BranchRemoteConfigEntry[]>,
  getExistingBranches: () => Promise<ReadonlySet<string>>
): Promise<boolean> {
  const target: Pick<GitPushTarget, 'remoteName' | 'remoteUrl'> = {
    remoteName: remote.name,
    remoteUrl: remote.url
  }
  const initialEntries = findWorktreeMetaReferencingRemote(store, repoId, target)
  // Require persisted creation provenance; names and URLs cannot prove ownership.
  if (!initialEntries.some(({ meta }) => meta.pushTarget?.remoteCreated === true)) {
    return false
  }
  const liveWorktreeKeys = await getLiveWorktreeKeys()
  // Re-read metadata after listing so a worktree created during the scan is protected.
  const referencingEntries = findWorktreeMetaReferencingRemote(store, repoId, target)
  if (!referencingEntries.some(({ meta }) => meta.pushTarget?.remoteCreated === true)) {
    return false
  }
  const stillClaimedByLiveWorktree = referencingEntries.some(({ worktreeId }) =>
    liveWorktreeKeys.has(worktreeIdentityKey(worktreeId))
  )
  if (stillClaimedByLiveWorktree) {
    return false
  }
  // Preserved branches still need their fork even after the worktree is gone.
  if (
    await hasBranchConfigUsingRemote(execGit, repoPath, target, {
      requireExistingBranch: true,
      getBranchRemoteConfig,
      getExistingBranches
    })
  ) {
    return false
  }
  return true
}

export async function reconcileOrphanedPrRemotesWithExec(
  repoPath: string,
  repoId: string,
  store: WorktreePushTargetStore,
  execGit: GitRemoteExec,
  liveWorktreePaths: readonly string[] | (() => Promise<readonly string[]>)
): Promise<string[]> {
  let cachedKeys: Promise<ReadonlySet<string>> | undefined
  const getLiveWorktreeKeys = (): Promise<ReadonlySet<string>> => {
    cachedKeys ??= Promise.resolve(
      typeof liveWorktreePaths === 'function' ? liveWorktreePaths() : liveWorktreePaths
    ).then(
      (paths) =>
        new Set(
          paths.map((path) => worktreeIdentityKey(`${repoId}${WORKTREE_ID_SEPARATOR}${path}`))
        )
    )
    return cachedKeys
  }
  let cachedBranchConfig: Promise<readonly BranchRemoteConfigEntry[]> | undefined
  const getBranchRemoteConfig = (): Promise<readonly BranchRemoteConfigEntry[]> =>
    (cachedBranchConfig ??= listBranchRemoteConfig(execGit, repoPath))
  let cachedExistingBranches: Promise<ReadonlySet<string>> | undefined
  const getExistingBranches = (): Promise<ReadonlySet<string>> =>
    (cachedExistingBranches ??= listExistingLocalBranches(execGit, repoPath))
  const reclaimed: string[] = []
  for (const remote of await listPrRemoteCandidates(execGit, repoPath)) {
    if (
      await shouldReclaimPrRemote(
        execGit,
        repoPath,
        repoId,
        store,
        remote,
        getLiveWorktreeKeys,
        getBranchRemoteConfig,
        getExistingBranches
      )
    ) {
      await execGit(['remote', 'remove', remote.name], repoPath)
      reclaimed.push(remote.name)
    }
  }
  return reclaimed
}

function hasRepoRemoteCreatedPushTarget(store: WorktreePushTargetStore, repoId: string): boolean {
  // Partial or null test stores may omit getAllWorktreeMeta; treat them as having no fork remote provenance.
  if (typeof store?.getAllWorktreeMeta !== 'function') {
    return false
  }
  for (const [worktreeId, meta] of Object.entries(store.getAllWorktreeMeta())) {
    if (getRepoIdFromWorktreeId(worktreeId) === repoId && meta.pushTarget?.remoteCreated === true) {
      return true
    }
  }
  return false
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

/** Best-effort, rate-limited sweep run alongside single-target cleanup (see call sites). */
export async function reconcileOrphanedPrRemotes(
  repoPath: string,
  repoId: string,
  store: WorktreePushTargetStore,
  gitOptions: { wslDistro?: string } = {}
): Promise<void> {
  // Without Orca-created fork remote provenance for this repo, nothing can be reclaimed; skip Git scans.
  if (!shouldReconcileNow(repoId) || !hasRepoRemoteCreatedPushTarget(store, repoId)) {
    return
  }
  const now = Date.now()
  for (const [id, at] of lastReconciledAtByRepoId) {
    if (now - at >= RECONCILE_COOLDOWN_MS) {
      lastReconciledAtByRepoId.delete(id)
    }
  }
  lastReconciledAtByRepoId.set(repoId, now)
  try {
    logReclaimed(
      repoPath,
      await reconcileOrphanedPrRemotesWithExec(
        repoPath,
        repoId,
        store,
        (args, cwd) => gitExecFileAsync(args, { cwd, ...gitOptions }),
        async () =>
          (await listWorktreesSharedStrictAllowingTrueEmpty(repoPath, gitOptions)).map(
            (worktree) => worktree.path
          )
      )
    )
  } catch (error) {
    lastReconciledAtByRepoId.delete(repoId)
    console.warn(`[worktrees] Failed to reconcile orphaned PR remotes for ${repoPath}`, error)
  }
}
