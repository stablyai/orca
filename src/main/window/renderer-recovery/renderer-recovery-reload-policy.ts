import type { WebContents } from 'electron'

import { DEFAULT_RENDERER_RECOVERY_MAX_RECOVERIES } from '../../crash-reporting/recovery/renderer-recovery-circuit-breaker'
import type {
  RecoveryReload,
  RecoveryReloadMilestone,
  RecoveryReloadTrigger
} from './renderer-recovery-reload-contracts'

// Retry once before handing recovery back to the user.
const RENDERER_RECOVERY_LOAD_ATTEMPTS = 2
// Windows reported launch failure up to 187 ms after loadFile rejected.
export const WINDOWS_LAUNCH_FAILURE_GRACE_MS = 200
// On Windows and Linux the exit can trail a load failure by hundreds of milliseconds.
export const RENDERER_EXIT_WAIT_MS = 450
export const RENDERER_EXIT_GRACE_MS = 50
// The normal recovery timer fires in 250 ms. Recheck if it was cancelled without a new load.
export const RECOVERY_RECHECK_MS = 500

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

export function shouldWaitForRendererExit(
  reload: RecoveryReload,
  errorCode: string | undefined,
  contents: WebContents
): boolean {
  const mac = process.platform === 'darwin'
  // A blank load can fail just before the next renderer exit schedules its own recovery.
  const linuxCrash = process.platform === 'linux' && reload.details.reason === 'crashed'
  // Only defer while another automatic recovery is available. A prompt's count can be stale.
  const windowsKill =
    process.platform === 'win32' &&
    reload.trigger === 'automatic' &&
    reload.details.reason === 'killed' &&
    reload.details.exitCode === 1 &&
    reload.recentRecoveryCount < DEFAULT_RENDERER_RECOVERY_MAX_RECOVERIES
  const waitForBlank = (mac || linuxCrash || windowsKill) && canRetryBlank(reload)
  return (
    (!reload.exitRecovery || (!mac && reload.exitRecovery === 'followup')) &&
    !isWindowsLaunch(reload) &&
    (reload.milestone === 'committed' || waitForBlank) &&
    errorCode === 'ERR_FAILED' &&
    !contents.isDestroyed() &&
    contents.getOSProcessId() === 0
  )
}

export function adoptNavigation(reload: RecoveryReload): void {
  if (reload.exitRecovery === 'retry') {
    reload.exitRecovery = 'replacement'
  }
  if (
    reload.exitRecovery === 'replacement' ||
    (reload.exitRecovery === 'waiting' && process.platform !== 'darwin')
  ) {
    reload.protectReplacementPtys = true
  }
  reload.superseded = true
}

// Resume can renew a load's budget, but the same veto only gets one wait.
export function remainingRetryVetoTime(reload: RecoveryReload, timeoutMs: number): number {
  const now = performance.now()
  reload.retryVetoUntil ??= now + timeoutMs
  return reload.retryVetoUntil - now
}

// A blank retry or its replacement must not consume the grace for a committed failure.
export function inheritCommittedWait(
  reload: RecoveryReload,
  previous: RecoveryReload | null,
  trigger: RecoveryReloadTrigger
): void {
  if (
    trigger === 'automatic' &&
    !isWindowsLaunch(reload) &&
    (previous?.exitRecovery === 'waiting' || previous?.exitRecovery === 'followup')
  ) {
    reload.exitRecovery = 'followup'
  }
}
