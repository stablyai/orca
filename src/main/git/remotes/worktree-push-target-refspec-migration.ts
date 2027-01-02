import { gitExecFileAsync } from '../command-runner/git-exec-file'
import {
  clearForkRemoteFetchRefspec,
  ensureRemoteTracksBranchNarrowly,
  getRemoteFetchRefspecs,
  pruneUntrackedForkRemoteRefs,
  remoteHasUrl,
  wildcardForkFetchRefspec
} from '../refs/fork-remotes/fork-remote-refspec'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { parseGitRemoteFetchUrls } from '#shared/git/remotes/git-remote-url-index'
import { iterateProcessOutputLines } from '#shared/process-observation/process-output-field-scanner'
import {
  listBranchRemoteConfig,
  remoteHasOrcaProvenance,
  sameGitHubRemoteUrl,
  type GitRemoteExec,
  type WorktreePushTargetStore
} from './worktree-push-target-cleanup'
import type { ForkRemoteConfigQueue } from './worktree-push-target-setup'

const NEVER_MIGRATE_REMOTE_NAMES = new Set(['origin', 'upstream'])
// A pr-* name alone does not prove ownership.
const PR_REMOTE_NAME_PREFIX = 'pr-'

async function readRemoteFetchUrls(
  execGit: GitRemoteExec,
  repoPath: string
): Promise<Map<string, string>> {
  try {
    return parseGitRemoteFetchUrls((await execGit(['remote', '-v'], repoPath)).stdout)
  } catch {
    return new Map()
  }
}

function collectProvenBranchesByRemote(
  store: WorktreePushTargetStore,
  repoId: string,
  fetchUrls: ReadonlyMap<string, string>
): Map<string, Set<string>> {
  const branchesByRemote = new Map<string, Set<string>>()
  const provenRemotes = new Set<string>()
  for (const [worktreeId, meta] of Object.entries(store.getAllWorktreeMeta())) {
    if (getRepoIdFromWorktreeId(worktreeId) !== repoId || !meta.pushTarget) {
      continue
    }
    const { remoteName, branchName, remoteCreated, remoteUrl } = meta.pushTarget
    const fetchUrl = fetchUrls.get(remoteName)
    if (remoteCreated && remoteUrl && fetchUrl && sameGitHubRemoteUrl(fetchUrl, remoteUrl)) {
      provenRemotes.add(remoteName)
    }
    const branches = branchesByRemote.get(remoteName) ?? new Set<string>()
    branches.add(branchName)
    branchesByRemote.set(remoteName, branches)
  }
  for (const remoteName of branchesByRemote.keys()) {
    if (!provenRemotes.has(remoteName)) {
      branchesByRemote.delete(remoteName)
    }
  }
  return branchesByRemote
}

async function listBranchUpstreams(
  execGit: GitRemoteExec,
  repoPath: string
): Promise<Map<string, Set<string>>> {
  const { stdout } = await execGit(
    ['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', 'refs/heads/'],
    repoPath
  )
  const upstreams = new Map<string, Set<string>>()
  for (const row of iterateProcessOutputLines(stdout)) {
    const [remote, ref] = row.split('\0')
    if (ref?.startsWith('refs/heads/')) {
      const branches = upstreams.get(remote) ?? new Set<string>()
      upstreams.set(remote, branches.add(ref.slice('refs/heads/'.length)))
    }
  }
  return upstreams
}

/** Return rewritten remotes after narrowing and best-effort local ref pruning. */
export async function migrateForkRemoteRefspecsWithExec(
  repoPath: string,
  repoId: string,
  store: WorktreePushTargetStore,
  execGit: GitRemoteExec,
  queueConfig: ForkRemoteConfigQueue = (write) => write()
): Promise<string[]> {
  const fetchUrls = await readRemoteFetchUrls(execGit, repoPath)
  const branchesByRemote = collectProvenBranchesByRemote(store, repoId, fetchUrls)
  // External removal can purge every metadata trace; also discover on-disk pr-* remotes.
  const candidateNames = new Set(branchesByRemote.keys())
  for (const remoteName of fetchUrls.keys()) {
    if (
      remoteName.startsWith(PR_REMOTE_NAME_PREFIX) &&
      !candidateNames.has(remoteName) &&
      (await remoteHasOrcaProvenance(execGit, repoPath, remoteName))
    ) {
      candidateNames.add(remoteName)
    }
  }
  if (candidateNames.size === 0) {
    return []
  }
  // Preserved branch config can outlive metadata; retain those existing branches in narrow tracking.
  for (const { branchName, value } of await listBranchRemoteConfig(execGit, repoPath)) {
    if (candidateNames.has(value)) {
      const branches = branchesByRemote.get(value) ?? new Set<string>()
      branches.add(branchName)
      branchesByRemote.set(value, branches)
    }
  }
  const migrated: string[] = []
  let upstreams: Map<string, Set<string>> | undefined
  for (const remoteName of candidateNames) {
    if (NEVER_MIGRATE_REMOTE_NAMES.has(remoteName)) {
      continue
    }
    const branches = branchesByRemote.get(remoteName) ?? new Set<string>()
    // One turn per remote, so a waiting setup never sits behind the whole sweep.
    const narrowed = await queueConfig(async () => {
      if (!(await remoteHasUrl(execGit, repoPath, remoteName))) {
        return false
      }
      const before = await getRemoteFetchRefspecs(execGit, repoPath, remoteName)
      const wasWide = before.includes(wildcardForkFetchRefspec(remoteName))
      // A preserved local branch can track a differently named PR head after its workspace is gone.
      if (wasWide && before.length === 1 && branches.size > 0) {
        upstreams ??= await listBranchUpstreams(execGit, repoPath)
        for (const branch of upstreams.get(remoteName) ?? []) {
          branches.add(branch)
        }
      }
      try {
        if (branches.size === 0) {
          // Unpinned stock-wide remotes can stop fetching without removal; preserve custom refspecs on user-configured remotes.
          if (!wasWide) {
            return false
          }
          await clearForkRemoteFetchRefspec(execGit, repoPath, remoteName)
        } else {
          for (const branch of branches) {
            await ensureRemoteTracksBranchNarrowly(execGit, repoPath, remoteName, branch)
          }
        }
      } catch (error) {
        // A failed config write must not prune this remote or stop the rest of the sweep.
        console.warn(`[worktrees] Could not narrow fetch refspec for ${remoteName}:`, error)
        return false
      }
      // Concurrent removal may leave config-only ghosts; recheck URL and repair best-effort without claiming a lock.
      if (!(await remoteHasUrl(execGit, repoPath, remoteName))) {
        await execGit(['config', '--remove-section', `remote.${remoteName}`], repoPath).catch(
          () => {}
        )
        return false
      }
      return wasWide
    })
    if (!narrowed) {
      continue
    }
    // Ref pruning is local and best-effort; fetch narrowing survives cleanup failure.
    await pruneUntrackedForkRemoteRefs(execGit, repoPath, remoteName, branches).catch(() => [])
    migrated.push(remoteName)
  }
  return migrated
}

// Rate-limit subprocess-heavy migration per repo across bursts of worktree creation.
const MIGRATE_COOLDOWN_MS = 60 * 60 * 1000
const lastMigratedAtByRepoId = new Map<string, number>()

function shouldMigrateNow(repoId: string): boolean {
  const last = lastMigratedAtByRepoId.get(repoId)
  return last === undefined || Date.now() - last >= MIGRATE_COOLDOWN_MS
}

/** Best-effort, rate-limited sweep; call sites fire this without awaiting it. */
export async function migrateForkRemoteRefspecs(
  repoPath: string,
  repoId: string,
  store: WorktreePushTargetStore,
  gitOptions: { wslDistro?: string },
  queueConfig: ForkRemoteConfigQueue
): Promise<void> {
  if (!shouldMigrateNow(repoId)) {
    return
  }
  lastMigratedAtByRepoId.set(repoId, Date.now())
  try {
    const migrated = await migrateForkRemoteRefspecsWithExec(
      repoPath,
      repoId,
      store,
      (args, cwd) => gitExecFileAsync(args, { cwd, ...gitOptions }),
      queueConfig
    )
    if (migrated.length > 0) {
      console.log(
        `[worktrees] Narrowed fetch refspec for ${migrated.length} fork remote(s) in ${repoPath}: ${migrated.join(', ')}`
      )
    }
  } catch (error) {
    console.warn(`[worktrees] Fork remote refspec migration failed for ${repoPath}:`, error)
  }
}
