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
  releaseWslStoppedWorktreeRescan
} from '../../../wsl/discovery/wsl-stopped-worktree-rescan-registry'

export type WslDistroNotRunning = NonNullable<DetectedWorktreeListResult['wslDistroStopped']>

let notifyRepoWorktreesChanged: ((repoId: string) => void) | null = null

export function setWslStoppedWorktreeRescanNotifier(
  notify: ((repoId: string) => void) | null
): void {
  notifyRepoWorktreesChanged = notify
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

/** Re-list on a wake or a settled running read; never probes, and holds one pending re-scan per repo. */
export function rescanWorktreesWhenWslDistroRuns(repoId: string, distro: string): void {
  const wanted = distro.trim().toLowerCase()
  const rescan = (): void => {
    releaseWslStoppedWorktreeRescan(repoId, cancel)
    notifyRepoWorktreesChanged?.(repoId)
  }
  const cancelDeferred = deferUntilWslDistroRunning(distro, `worktree-scan:${repoId}`, rescan)
  const unsubscribeNotes = onWslDistroGateNote((note) => {
    if (note.kind === 'woken' && note.distro.trim().toLowerCase() === wanted) {
      rescan()
    }
  })
  const cancel = (): void => {
    cancelDeferred()
    unsubscribeNotes()
  }
  holdWslStoppedWorktreeRescan(repoId, cancel)
}
