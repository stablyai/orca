import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { hasLiveFullWindowOrFallback } from '../../../host/full-window-broadcast-port'
import { isWslBackedPath } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import { onAnyRepoActivity } from '../../../workspaces/catalog/worktree-activity-signal'
import {
  createLocalAdminFingerprintVerifier,
  type KnownLinkedWorktreeStamps
} from './repo-worktree-admin-fingerprint'
import type { RuntimeClientEventBus } from '../../client/events/runtime-client-event-bus'
import type { RepoWorktreeScans } from './repo-worktree-scans'

const FIRST_CHECK_DELAY_MS = 500
const MIN_CHECK_INTERVAL_MS = 5_000
// The desktop watcher's spacing for its own full read after activity.
const MIN_FULL_READ_INTERVAL_MS = 30_000

type WindowlessWorktreeChangeCheckHost = {
  getRepos(): Repo[]
  readonly repoScans: Pick<RepoWorktreeScans, 'peekObservation'>
  readonly clients: Pick<RuntimeClientEventBus, 'hasClients' | 'onClientJoined'>
  announce(repoId: string): void
}

/**
 * The Git watcher runs only beside a desktop window. Without one, a finished command or agent step
 * re-reads its repo's Git records (files only, never Git) and tells paired clients when they moved.
 * Each check reads the worktree list and the worktrees that were active; the others wait for a full read.
 * While no client is connected, the repo waits and is re-read once when one joins.
 */
export function installWindowlessWorktreeChangeCheck(
  host: WindowlessWorktreeChangeCheckHost
): () => void {
  const pending = new Map<string, ReturnType<typeof setTimeout>>()
  const lastCheckedAt = new Map<string, number>()
  const knownFingerprints = new Map<string, string>()
  const waitingForClient = new Set<string>()
  const activeCheckouts = new Map<string, Set<string>>()
  const fullReads = new Map<string, { at: number; stamps: KnownLinkedWorktreeStamps }>()
  const nextFullRead = new Map<string, ReturnType<typeof setTimeout>>()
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
    if (!repo || !observation?.adminFingerprint || observation.outcome.kind !== 'rows') {
      return null
    }
    // Reading a distro's files from Windows starts a stopped one.
    return [repo, ...observation.outcome.worktrees].some((row) => isWslBackedPath(row.path))
      ? null
      : { repo, observation, fingerprint: observation.adminFingerprint }
  }

  const forgetFullRead = (repoId: string): void => {
    fullReads.delete(repoId)
    clearTimeout(nextFullRead.get(repoId))
    nextFullRead.delete(repoId)
  }

  /** The stamps this check may reuse: none when a full read is due. */
  const stampsForCheck = (repoId: string): KnownLinkedWorktreeStamps => {
    const changedCheckouts = activeCheckouts.get(repoId) ?? []
    activeCheckouts.delete(repoId)
    const last = fullReads.get(repoId)
    const fullReadIn = last ? last.at + MIN_FULL_READ_INTERVAL_MS - Date.now() : 0
    if (last && fullReadIn > 0) {
      last.stamps.changedCheckouts = changedCheckouts
      if (!nextFullRead.has(repoId)) {
        const timer = setTimeout(() => {
          nextFullRead.delete(repoId)
          schedule(repoId)
        }, fullReadIn)
        timer.unref?.()
        nextFullRead.set(repoId, timer)
      }
      return last.stamps
    }
    forgetFullRead(repoId)
    const stamps = { byEntryName: new Map<string, string>(), changedCheckouts }
    fullReads.set(repoId, { at: Date.now(), stamps })
    return stamps
  }

  const check = async (repoId: string): Promise<void> => {
    const listed = checkable(repoId)
    const known = knownFingerprints.get(repoId)
    if (!listed || !known) {
      knownFingerprints.delete(repoId)
      activeCheckouts.delete(repoId)
      forgetFullRead(repoId)
      return
    }
    const verifier = createLocalAdminFingerprintVerifier(
      listed.repo,
      listed.observation,
      stampsForCheck(repoId)
    )
    const probe = await verifier.probe({ fresh: true })
    if (disposed) {
      return
    }
    if (probe === 'timeout' || probe.fingerprint === null) {
      fullReads.delete(repoId)
      return
    }
    if (probe.fingerprint !== known && !host.clients.hasClients()) {
      waitingForClient.add(repoId)
      return
    }
    knownFingerprints.set(repoId, probe.fingerprint)
    if (probe.fingerprint !== known) {
      host.announce(repoId)
    }
  }

  const schedule = (repoId: string): void => {
    if (pending.has(repoId)) {
      return
    }
    const nextAllowedIn = (lastCheckedAt.get(repoId) ?? 0) + MIN_CHECK_INTERVAL_MS - Date.now()
    const timer = setTimeout(
      () => {
        pending.delete(repoId)
        if (!host.clients.hasClients()) {
          waitingForClient.add(repoId)
          return
        }
        lastCheckedAt.set(repoId, Date.now())
        void check(repoId).catch((error: unknown) =>
          console.warn('[worktrees] could not check for outside changes', error)
        )
      },
      Math.max(FIRST_CHECK_DELAY_MS, nextAllowedIn)
    )
    timer.unref?.()
    pending.set(repoId, timer)
  }

  const stopActivity = onAnyRepoActivity((repoId, checkoutPath) => {
    // Without an earlier full read, the next check reads every worktree anyway.
    if (checkoutPath && fullReads.has(repoId)) {
      let active = activeCheckouts.get(repoId)
      if (!active) {
        activeCheckouts.set(repoId, (active = new Set()))
      }
      active.add(checkoutPath)
    }
    if (pending.has(repoId) || waitingForClient.has(repoId)) {
      return
    }
    const listed = checkable(repoId)
    if (!listed) {
      return
    }
    // Taken now: another reader may list the new workspace before the check, and announces nothing.
    if (!knownFingerprints.has(repoId)) {
      forgetFullRead(repoId)
      knownFingerprints.set(repoId, listed.fingerprint)
    }
    if (host.clients.hasClients()) {
      schedule(repoId)
    } else {
      waitingForClient.add(repoId)
    }
  })
  const stopClients = host.clients.onClientJoined(() => {
    for (const repoId of waitingForClient) {
      schedule(repoId)
    }
    waitingForClient.clear()
  })

  return () => {
    disposed = true
    stopActivity()
    stopClients()
    for (const timer of [...pending.values(), ...nextFullRead.values()]) {
      clearTimeout(timer)
    }
    pending.clear()
    nextFullRead.clear()
  }
}
