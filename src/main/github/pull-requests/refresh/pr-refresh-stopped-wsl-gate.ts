import { foregroundAgeMs, isBackground } from './pr-refresh-candidate-policy'
import type { PRRefreshQueue, PRRefreshQueueEntry } from './pr-refresh-queue'
import {
  blockedWslDistroForPath,
  wslDistroForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  onWslDistroGateNote,
  wasWslDistroLastSeenRunningSettled
} from '../../../wsl/discovery/wsl-background-distro-gate'
import { onConfirmedRunningWslDistros } from '../../../wsl/discovery/wsl-running-distro-cache'

/** Longest a skipped row waits: an unselected row's Default interval, not a settled row's 15 min. */
export const STOPPED_WSL_PR_HOLD_MAX_MS = 120_000
/** Shortest wait: a settled row's 10 s would lapse the 15 s running lease on every refocus. A
 *  start still shows at once, since main hearing the distro run releases the hold. */
export const STOPPED_WSL_PR_HOLD_MIN_MS = 60_000

type Hold = { distro: string; until: number }

/**
 * E9: gh/Git in a stopped distro's repo boots it, so a background read there is skipped. A skipped
 * row never gains data, so without a hold every window refocus re-exposes it as due now and asks
 * wsl.exe again. The hold ends early once main hears the distro runs.
 */
export class StoppedWslPRHolds {
  private readonly holds = new Map<string, Hold>()
  private unsubscribe: (() => void) | null = null

  constructor(
    private readonly queue: PRRefreshQueue,
    private readonly schedule: () => void
  ) {}

  async skip(entry: PRRefreshQueueEntry): Promise<boolean> {
    const { repoPath, localGitOptions } = entry.candidate
    if (!isBackground(entry.reason) || !wslDistroForPath(repoPath, localGitOptions?.wslDistro)) {
      return false
    }
    const blocked = await blockedWslDistroForPath(repoPath, localGitOptions?.wslDistro)
    if (!blocked) {
      return false
    }
    // A paired client's retry-after reads hosted gates: its ask keeps the old, unheld skip.
    if (!entry.hosted && !entry.key.startsWith('hosted::')) {
      this.hold(entry.key, blocked.distro, entry)
    }
    return true
  }

  private hold(key: string, distro: string, entry: PRRefreshQueueEntry): void {
    const holdMs = Math.min(
      Math.max(foregroundAgeMs(entry.candidate), STOPPED_WSL_PR_HOLD_MIN_MS),
      STOPPED_WSL_PR_HOLD_MAX_MS
    )
    const until = Date.now() + holdMs
    // Never shorten a longer gate already set, e.g. an error backoff.
    if (this.queue.backgroundGateUntil(key) >= until) {
      return
    }
    this.queue.protectBackgroundUntil(key, until)
    this.holds.set(key, { distro: distro.toLowerCase(), until })
    this.unsubscribe ??= this.subscribe()
  }

  private subscribe(): () => void {
    const stopNotes = onWslDistroGateNote((note) => {
      if (note.kind === 'woken') {
        this.release([note.distro])
      }
    })
    // A list probed while a distro was still stopping names it too: only a settled one releases.
    const stopRunning = onConfirmedRunningWslDistros((distros) =>
      this.release(distros.filter((distro) => wasWslDistroLastSeenRunningSettled(distro)))
    )
    return () => {
      stopNotes()
      stopRunning()
    }
  }

  /** The distros run (or a user act may have started them): their held rows may read now. */
  release(distros: readonly string[]): void {
    const running = new Set(distros.map((distro) => distro.toLowerCase()))
    let released = false
    for (const [key, hold] of this.holds) {
      if (!running.has(hold.distro) && hold.until > Date.now()) {
        continue
      }
      this.holds.delete(key)
      // A later gate (an error backoff) replaced this hold: leave it be.
      if (!running.has(hold.distro) || this.queue.backgroundGateUntil(key) !== hold.until) {
        continue
      }
      this.queue.protectBackgroundUntil(key, Date.now())
      const pending = this.queue.get(key)
      if (pending && pending.dueAt === hold.until) {
        pending.dueAt = Date.now()
      }
      released = true
    }
    if (this.holds.size === 0) {
      this.unsubscribe?.()
      this.unsubscribe = null
    }
    if (released) {
      this.schedule()
    }
  }
}
