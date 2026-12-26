import type { WebContents } from 'electron'

import type { RecoveryReload, RecoveryReloadMilestone } from './renderer-recovery-reload-contracts'

// Retry once before handing recovery back to the user.
const RENDERER_RECOVERY_LOAD_ATTEMPTS = 2
// Windows reported launch failure up to 187 ms after loadFile rejected.
export const WINDOWS_LAUNCH_FAILURE_GRACE_MS = 200
// On macOS loadFile can reject with PID 0 a few ms before render-process-gone.
export const MAC_RENDERER_EXIT_GRACE_MS = 50
// The normal recovery timer fires in 250 ms. Recheck if it was cancelled without a new load.
export const MAC_RECOVERY_RECHECK_MS = 500

const MILESTONE_RANK: Record<RecoveryReloadMilestone, number> = {
  none: 0,
  committed: 1,
  'dom-ready': 2
}

export function canRetryBlank(reload: RecoveryReload): boolean {
  return reload.attempt < RENDERER_RECOVERY_LOAD_ATTEMPTS && reload.milestone === 'none'
}

export function isWindowsLaunch(reload: RecoveryReload): boolean {
  return process.platform === 'win32' && reload.details.reason === 'launch-failed'
}

export function observeMilestone(
  reload: RecoveryReload | null,
  milestone: RecoveryReloadMilestone
): void {
  if (!reload || MILESTONE_RANK[milestone] <= MILESTONE_RANK[reload.milestone]) {
    return
  }
  reload.milestone = milestone
  reload.progressedSinceArm = true
}

export function shouldWaitForMacExit(
  reload: RecoveryReload,
  errorCode: string | undefined,
  contents: WebContents
): boolean {
  return (
    process.platform === 'darwin' &&
    !reload.macRecovery &&
    (reload.milestone === 'committed' || canRetryBlank(reload)) &&
    errorCode === 'ERR_FAILED' &&
    !contents.isDestroyed() &&
    contents.getOSProcessId() === 0
  )
}

export function adoptNavigation(reload: RecoveryReload): void {
  if (reload.macRecovery === 'retry' || reload.macRecovery === 'replacement') {
    reload.macRecovery = 'replacement'
    reload.protectReplacementPtys = true
  }
  reload.superseded = true
}

// Resume can renew a load's budget, but the same veto only gets one wait.
export function remainingMacVetoTime(reload: RecoveryReload, timeoutMs: number): number {
  const now = performance.now()
  reload.macVetoUntil ??= now + timeoutMs
  return reload.macVetoUntil - now
}

// A blank retry or its replacement must not consume the grace for a committed failure.
export function deferredCommittedLoad(latest: RecoveryReload | null): boolean {
  return latest?.macRecovery === 'waiting' || latest?.macRecovery === 'followup'
}

export function macWaitState(reload: RecoveryReload): NonNullable<RecoveryReload['macRecovery']> {
  if (reload.macRecovery === 'followup') {
    return 'waiting'
  }
  return reload.macRecovery ?? (canRetryBlank(reload) ? 'retry' : 'waiting')
}
