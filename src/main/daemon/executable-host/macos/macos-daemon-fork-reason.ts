import { posix } from 'node:path'
import type { ForkFallbackValue } from '../../../../shared/terminal/daemon/daemon-tcc-denial-capture'
import { DaemonStartError } from '../../launch/daemon-start-error'
import { errorMessage } from '../../../../shared/errors/error-message'

export type MacDaemonForkReason = Exclude<ForkFallbackValue, 'none' | 'unknown'>

export type MacStableLaunchFallbackReason =
  | 'prepare-failed'
  | 'deadline'
  | 'bootstrap-refused'
  | 'exited-before-ready'
  | 'endpoint-taken'

const MAC_STABLE_BUNDLE_EXEC_SUFFIX = '/orca agents.app/contents/macos/orca agents'
const MAC_STABLE_BUNDLE_DIR_MARKER = '/daemon-host/macos/terminal-host-'

// Why this app's latest launch forked instead of using launchd; null after a launchd launch.
let lastMacForkReason: MacDaemonForkReason | null = null

export function setLastMacDaemonForkReason(reason: MacDaemonForkReason | null): void {
  lastMacForkReason = reason
}

export function getLastMacDaemonForkReason(): MacDaemonForkReason | null {
  return lastMacForkReason
}

/** Permit fork fallback only before the handoff deadline. */
export function fallBackToFork(
  reason: MacStableLaunchFallbackReason,
  error: unknown,
  deadlineMs: number
): { kind: 'fallback'; reason: MacDaemonForkReason } {
  if (Date.now() > deadlineMs) {
    const base = errorMessage(error)
    throw new DaemonStartError(
      'launchd_deadline',
      `macOS launchd fallback failed (${reason}): ${base}`,
      { cause: error }
    )
  }
  setLastMacDaemonForkReason(reason)
  console.warn(
    `[daemon] macOS terminal host fallback reason=${reason}; forking from the app`,
    error
  )
  return { kind: 'fallback', reason }
}

/** True when launchd was eligible on this Mac but declined/failed, so staged handover must not downgrade to Electron fork. */
export function macDaemonForkDowngradesLaunchd(
  reason: MacDaemonForkReason | null = lastMacForkReason
): boolean {
  return reason !== null && reason !== 'not-eligible' && reason !== 'os-too-old'
}

/**
 * Fail-closed check: returns true unless the incumbent identity positively proves it was NOT
 * launched from the macOS stable-bundle (`Orca Agents.app`) launchd helper.
 */
export function isMacLaunchdIncumbentIdentity(
  identity: { providerSpawn?: boolean; spawnerExecPath?: string | null } | null | undefined,
  userDataPath?: string | null
): boolean {
  if (!identity || identity.providerSpawn === true) {
    return true
  }
  const spawnerExecPath = identity.spawnerExecPath?.trim()
  if (!spawnerExecPath || !spawnerExecPath.startsWith('/')) {
    return true
  }
  const normalizedPath = spawnerExecPath.toLowerCase()
  const stableCopyPrefix = userDataPath
    ? posix.join(userDataPath, 'daemon-host', 'macos', 'terminal-host-').toLowerCase()
    : null
  return (
    normalizedPath.endsWith(MAC_STABLE_BUNDLE_EXEC_SUFFIX) ||
    normalizedPath.includes(MAC_STABLE_BUNDLE_DIR_MARKER) ||
    Boolean(stableCopyPrefix && normalizedPath.startsWith(stableCopyPrefix))
  )
}
