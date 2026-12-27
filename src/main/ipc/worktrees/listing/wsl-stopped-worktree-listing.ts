import type { DetectedWorktreeListResult } from '../../../../shared/worktree/types'
import {
  deferUntilWslDistroRunning,
  onWslDistroGateNote
} from '../../../wsl/discovery/wsl-background-distro-gate'
import {
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { OvertakenWorktreeRelist } from '../../../workspaces/catalog/overtaken-worktree-relist'
import {
  holdWslStoppedWorktreeRescan,
  releaseAllWslStoppedWorktreeRescans,
  releaseWslStoppedWorktreeRescan
} from '../../../wsl/discovery/wsl-stopped-worktree-rescan-registry'
import { onWslBridgeBackOnline } from '../../../wsl/host-lifecycle/wsl-bridge-back-online'
import { wslBridgeOffline } from '../../../wsl/host-lifecycle/wsl-bridge-offline'

export type WslDistroNotRunning = NonNullable<DetectedWorktreeListResult['wslDistroStopped']>

let generation = 0
export function captureWslRescanLifetime() {
  const current = generation
  return () => generation === current
}
let notifyRepoWorktreesChanged: ((repoId: string) => void) | null = null

export const overtakenWorktreeRelist = new OvertakenWorktreeRelist((repoId) =>
  notifyRepoWorktreesChanged?.(repoId)
)

export function setWslStoppedWorktreeRescanNotifier(
  notify: ((repoId: string) => void) | null
): void {
  notifyRepoWorktreesChanged = notify
  if (!notify) {
    generation++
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

/** Re-list on a wake or a settled running read; never probes, and holds one pending re-scan per repo. */
export function rescanWorktreesWhenWslDistroRuns(repoId: string, distro: string): void {
  if (!notifyRepoWorktreesChanged) {
    return
  }
  const wanted = distro.trim().toLowerCase()
  let cancelled = false
  const rescan = (): void => {
    if (cancelled) {
      return
    }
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
    cancelled = true
    cancelDeferred()
    unsubscribeNotes()
  }
  holdWslStoppedWorktreeRescan(repoId, cancel)
}

/** Re-list once the bridge is back online; until then nothing can list the repo. */
export function rescanWorktreesWhenBridgeOnline(repoId: string): void {
  // It may have come back while the refusal was on its way here.
  if (!wslBridgeOffline()) {
    notifyRepoWorktreesChanged?.(repoId)
    return
  }
  const cancel = onWslBridgeBackOnline(() => {
    releaseWslStoppedWorktreeRescan(repoId, cancel)
    notifyRepoWorktreesChanged?.(repoId)
  })
  holdWslStoppedWorktreeRescan(repoId, cancel)
}
