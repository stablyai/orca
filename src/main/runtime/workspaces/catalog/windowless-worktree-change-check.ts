import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { hasLiveFullWindowOrFallback } from '../../../host/full-window-broadcast-port'
import { isWslBackedPath } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import { onAnyRepoActivity } from '../../../workspaces/catalog/worktree-activity-signal'
import { createLocalAdminFingerprintVerifier } from './repo-worktree-admin-fingerprint'
import type { RepoWorktreeScans } from './repo-worktree-scans'

const FIRST_CHECK_DELAY_MS = 500
const MIN_CHECK_INTERVAL_MS = 5_000

type WindowlessWorktreeChangeCheckHost = {
  getRepos(): Repo[]
  readonly repoScans: Pick<RepoWorktreeScans, 'peekObservation'>
  announce(repoId: string): void
}

/**
 * The Git watcher runs only beside a desktop window. Without one, a finished command or agent step
 * re-reads its repo's Git records (files only, never Git) and tells paired clients when they moved.
 */
export function installWindowlessWorktreeChangeCheck(
  host: WindowlessWorktreeChangeCheckHost
): () => void {
  const pending = new Map<string, ReturnType<typeof setTimeout>>()
  const lastCheckedAt = new Map<string, number>()
  // A null baseline: a head patch cleared the fingerprint, so the first readable probe is a change.
  const knownFingerprints = new Map<string, string | null>()
  let disposed = false

  /** The repo with its last listing, or null when a window's watcher covers it or reading is unsafe. */
  const checkable = (repoId: string) => {
    if (hasLiveFullWindowOrFallback(null)) {
      // The window's watcher announces from here on, so an older baseline no longer counts.
      knownFingerprints.delete(repoId)
      return null
    }
    const repo = host
      .getRepos()
      .find((row) => row.id === repoId && getRepoExecutionHostId(row) === LOCAL_EXECUTION_HOST_ID)
    const observation = repo && host.repoScans.peekObservation(repo)?.observation
    if (!repo || observation?.outcome.kind !== 'rows') {
      return null
    }
    // Reading a distro's files from Windows starts a stopped one.
    return [repo, ...observation.outcome.worktrees].some((row) => isWslBackedPath(row.path))
      ? null
      : { repo, observation, fingerprint: observation.adminFingerprint }
  }

  const check = async (repoId: string): Promise<void> => {
    const listed = checkable(repoId)
    const known = knownFingerprints.get(repoId)
    if (!listed || known === undefined) {
      knownFingerprints.delete(repoId)
      return
    }
    const verifier = createLocalAdminFingerprintVerifier(listed.repo, listed.observation)
    const probe = await verifier.probe({ fresh: true })
    if (disposed || probe === 'timeout' || probe.fingerprint === null) {
      return
    }
    knownFingerprints.set(repoId, probe.fingerprint)
    if (probe.fingerprint !== known) {
      host.announce(repoId)
    }
  }

  const stop = onAnyRepoActivity((repoId) => {
    const listed = pending.has(repoId) ? null : checkable(repoId)
    if (!listed) {
      return
    }
    // Taken now: another reader may list the new workspace before the check, and announces nothing.
    if (!knownFingerprints.has(repoId)) {
      knownFingerprints.set(repoId, listed.fingerprint)
    }
    const nextAllowedIn = (lastCheckedAt.get(repoId) ?? 0) + MIN_CHECK_INTERVAL_MS - Date.now()
    const timer = setTimeout(
      () => {
        pending.delete(repoId)
        lastCheckedAt.set(repoId, Date.now())
        void check(repoId).catch((error: unknown) =>
          console.warn('[worktrees] could not check for outside changes', error)
        )
      },
      Math.max(FIRST_CHECK_DELAY_MS, nextAllowedIn)
    )
    timer.unref?.()
    pending.set(repoId, timer)
  })

  return () => {
    disposed = true
    stop()
    for (const timer of pending.values()) {
      clearTimeout(timer)
    }
    pending.clear()
  }
}
