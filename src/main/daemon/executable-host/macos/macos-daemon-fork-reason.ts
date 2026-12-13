import type { ForkFallbackValue } from '../../../../shared/terminal/daemon/daemon-tcc-denial-capture'

export type MacDaemonForkReason = Exclude<ForkFallbackValue, 'none' | 'unknown'>

// Why this app's latest launch forked instead of using launchd; null after a launchd launch.
let lastMacForkReason: MacDaemonForkReason | null = null

export function setLastMacDaemonForkReason(reason: MacDaemonForkReason | null): void {
  lastMacForkReason = reason
}

export function getLastMacDaemonForkReason(): MacDaemonForkReason | null {
  return lastMacForkReason
}

/** True when launchd was eligible on this Mac but declined/failed, so staged handover must not downgrade to Electron fork. */
export function macDaemonForkDowngradesLaunchd(): boolean {
  return (
    lastMacForkReason !== null &&
    lastMacForkReason !== 'not-eligible' &&
    lastMacForkReason !== 'os-too-old'
  )
}
