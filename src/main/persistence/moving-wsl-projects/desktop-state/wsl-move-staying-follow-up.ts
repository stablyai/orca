/**
 * Windows rarely list a project twice, so a listing that came too early for a hand-over is used
 * again once the move is finished, or asked for once more when the host may see its folders again.
 */
import type { HostWorktreeListing } from '../../../host-repo-catalog-snapshot/wsl-host-worktree-listing-observer'
import { errorMessage } from '../../../../shared/errors/error-message'
import { onWslMoveJournalChange } from '../cutover-recovery/wsl-move-cutover-journal'
import type { StayingHandOverWait } from './wsl-move-staying-hand-over'

/** A host answers from its last scan for 30 s, so a folder that is back can still read as missing. */
const ASK_AGAIN_AFTER_MS = 40_000

export type StayingFollowUpPorts = {
  handOver: (listing: HostWorktreeListing) => Promise<StayingHandOverWait>
  /** Null when the host is not connected or gave no fresh listing. */
  askHost: (environmentId: string, repoId: string) => Promise<HostWorktreeListing | null>
}

export function followStayingWorkspaces({ handOver, askHost }: StayingFollowUpPorts): {
  onListing: (listing: HostWorktreeListing) => Promise<void>
  stop: () => void
} {
  const unfinished = new Map<string, HostWorktreeListing>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  const run = async (listing: HostWorktreeListing, mayAskAgain: boolean): Promise<void> => {
    const { environmentId, repoId } = listing
    const key = JSON.stringify([environmentId, repoId])
    clearTimeout(timers.get(key))
    timers.delete(key)
    unfinished.delete(key)
    try {
      const wait = await handOver(listing)
      if (wait === 'move-unfinished') {
        unfinished.set(key, listing)
      } else if (wait === 'folder-missing' && mayAskAgain) {
        clearTimeout(timers.get(key))
        const timer = setTimeout(() => {
          timers.delete(key)
          void askAgain(environmentId, repoId)
        }, ASK_AGAIN_AFTER_MS)
        timer.unref?.()
        timers.set(key, timer)
      }
    } catch (error) {
      console.warn('[wsl-move] Could not read what stayed here:', errorMessage(error))
    }
  }

  // Not again after this one: only a window's own listing earns it, so an absent drive is not polled.
  const askAgain = async (environmentId: string, repoId: string): Promise<void> => {
    const listing = await askHost(environmentId, repoId).catch(() => null)
    if (listing) {
      await run(listing, false)
    }
  }

  const stopFollowing = onWslMoveJournalChange(() => {
    const waiting = [...unfinished.values()]
    // After the write that is telling us has returned.
    void Promise.resolve().then(() => waiting.forEach((listing) => void run(listing, true)))
  })

  return {
    onListing: (listing) => run(listing, true),
    stop: () => {
      stopFollowing()
      timers.forEach((timer) => clearTimeout(timer))
      timers.clear()
      unfinished.clear()
    }
  }
}
