import type { DetectedWorktreeListResult } from '../../../../shared/worktree/types'
import {
  deferUntilWslDistroRunning,
  onWslDistroGateNote
} from '../../../wsl/discovery/wsl-background-distro-gate'
import {
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  holdWslStoppedWorktreeRescan,
  releaseAllWslStoppedWorktreeRescans,
  releaseWslStoppedWorktreeRescan
} from '../../../wsl/discovery/wsl-stopped-worktree-rescan-registry'

export type WslDistroNotRunning = NonNullable<DetectedWorktreeListResult['wslDistroStopped']>

let generation = 0
export function captureWslRescanLifetime() {
  const current = generation
  return () => generation === current
}
let notifyRepoWorktreesChanged: ((repoId: string) => void) | null = null

export function setWslStoppedWorktreeRescanNotifier(
  notify: ((repoId: string) => void) | null
): void {
  notifyRepoWorktreesChanged = notify
  if (!notify) {
    generation++
    overtakenListings.clear()
    releaseAllWslStoppedWorktreeRescans()
  }
}

export function wslDistroNotRunningForScanFailure(error: unknown): WslDistroNotRunning | null {
  if (error instanceof WslDistroStoppedError) {
    return { distro: error.distro, state: 'stopped' }
  }
  if (error instanceof WslDistroUnverifiableError) {
    return { distro: error.distro, state: 'unverifiable' }
  }
  return null
}

// Bounded, so a repo whose scans never settle isn't scanned for ever.
const OVERTAKEN_RELIST_DELAYS_MS = [5_000, 30_000, 120_000] as const
const overtakenListings = new Map<string, number>()

/** What overtook the scans may announce nothing, and without rows a new project looks empty. */
export function relistOvertakenWorktreesLater(repoId: string): void {
  const earlier = overtakenListings.get(repoId) ?? 0
  const delay = OVERTAKEN_RELIST_DELAYS_MS[earlier]
  if (delay === undefined || !notifyRepoWorktreesChanged) {
    return
  }
  overtakenListings.set(repoId, earlier + 1)
  holdRescan(repoId, (rescan) => {
    const timer = setTimeout(rescan, delay)
    return () => clearTimeout(timer)
  })
}

export function forgetOvertakenWorktreeListings(repoId: string): void {
  overtakenListings.delete(repoId)
}

/** Re-list on a wake or a settled running read; never probes, and holds one pending re-scan per repo. */
export function rescanWorktreesWhenWslDistroRuns(repoId: string, distro: string): void {
  if (!notifyRepoWorktreesChanged) {
    return
  }
  const wanted = distro.trim().toLowerCase()
  holdRescan(repoId, (rescan) => {
    const cancelDeferred = deferUntilWslDistroRunning(distro, `worktree-scan:${repoId}`, rescan)
    const unsubscribeNotes = onWslDistroGateNote((note) => {
      if (note.kind === 'woken' && note.distro.trim().toLowerCase() === wanted) {
        rescan()
      }
    })
    return () => {
      cancelDeferred()
      unsubscribeNotes()
    }
  })
}

function holdRescan(repoId: string, arm: (rescan: () => void) => () => void): void {
  let cancelled = false
  const disarm = arm(() => {
    if (cancelled) {
      return
    }
    releaseWslStoppedWorktreeRescan(repoId, cancel)
    notifyRepoWorktreesChanged?.(repoId)
  })
  const cancel = (): void => {
    cancelled = true
    disarm()
  }
  holdWslStoppedWorktreeRescan(repoId, cancel)
}
