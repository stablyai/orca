import { posix } from 'node:path'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { NODE_RUNTIME_DARWIN_MINIMUM_OS } from '../../../../shared/node-runtime/node-runtime-pin'
import { compareDottedVersions } from '../../../orcad/native-runtime/native-host-abi'
import type { ForkFallbackValue } from '../../../../shared/terminal/daemon/daemon-tcc-denial-capture'

export type MacDaemonForkReason = Exclude<ForkFallbackValue, 'none' | 'unknown'>

const MAC_STABLE_BUNDLE_EXEC_SUFFIX = '/orca agents.app/contents/macos/orca agents'
const MAC_STABLE_BUNDLE_DIR_MARKER = '/daemon-host/macos/terminal-host-'

export function initialMacDaemonForkReason(
  macosLoginSessionWatch: boolean
): MacDaemonForkReason | null {
  // GUI login-session watching excludes serve mode.
  if (
    process.platform !== 'darwin' ||
    !macosLoginSessionWatch ||
    !getAppEnvironment().isPackaged()
  ) {
    return 'not-eligible'
  }
  if (process.env.ORCA_DISABLE_MACOS_DAEMON_LAUNCHD === '1') {
    return 'disabled'
  }
  // Older Macs cannot load the helper’s Node runtime.
  const version = process.getSystemVersion?.()
  return !version || compareDottedVersions(version, NODE_RUNTIME_DARWIN_MINIMUM_OS) < 0
    ? 'os-too-old'
    : null
}

// Why this app's latest launch forked instead of using launchd; null after a launchd launch.
let lastMacForkReason: MacDaemonForkReason | null = null

export function setLastMacDaemonForkReason(reason: MacDaemonForkReason | null): void {
  lastMacForkReason = reason
}

export function getLastMacDaemonForkReason(): MacDaemonForkReason | null {
  return lastMacForkReason
}

/** Keep a healthy launchd incumbent during staged handover, including when new launches opt out. */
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
