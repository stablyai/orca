import { app } from 'electron'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { BROWSER_SIDECAR_OWNER_ENV } from '#shared/browser/runtime/browser-sidecar-lifetime'
import {
  PROFILE_STATE_DESKTOP_RECOVERY_FLAG,
  PROFILE_STATE_RECOVERY_FLAG
} from '#shared/orca-profiles/profile-state-recovery-command'
import {
  bundleCoordinationDir,
  decideServeParkHold,
  formatBundleIdentity,
  macCoordinationRoot
} from '#shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import {
  readJsonFileSync,
  readMacBundleIdentitySync,
  readServeParkRecordSync,
  resolveRealMacAppBundleSync,
  resolveRealPathSync
} from '#shared/remote-runtime/serve-supervisor/serve-bundle-park'
import { isOrcadSidecarLaunch } from '../../window/activation/foreground-activation-policy'
import { shipItRequestPath } from './shipit-leftover-recovery'

/** Hard cap so an interrupted macOS update never blocks reopening past a short handoff window. */
export const MAC_UPDATE_REOPEN_GUARD_MAX_AGE_MS = 90_000

const EXCLUDED_FLAGS = new Set([
  '--',
  '--serve',
  '--user-data-dir',
  '--help',
  '-h',
  '--version',
  '-v',
  PROFILE_STATE_RECOVERY_FLAG,
  PROFILE_STATE_DESKTOP_RECOVERY_FLAG
])

export type MacUpdateReopenDecision = 'continue' | 'exit-for-update'

export type MacUpdateReopenGuardInput = {
  platform?: NodeJS.Platform
  isPackaged?: boolean
  argv?: readonly string[]
  env?: NodeJS.ProcessEnv
  execPath?: string
  currentVersion?: string
  homeDir?: string
  now?: () => number
}

function hasExcludedArg(argv: readonly string[]): boolean {
  for (const arg of argv.slice(1)) {
    if (
      EXCLUDED_FLAGS.has(arg) ||
      arg.startsWith('--user-data-dir=') ||
      arg.includes('://') ||
      (arg.length > 0 && !arg.startsWith('-'))
    ) {
      return true
    }
  }
  return false
}

function isEligibleDesktopLaunch(input: {
  platform: NodeJS.Platform
  isPackaged: boolean
  argv: readonly string[]
  env: NodeJS.ProcessEnv
}): boolean {
  const { platform, isPackaged, argv, env } = input
  return (
    platform === 'darwin' &&
    isPackaged &&
    !env.ORCA_E2E_USER_DATA_DIR &&
    !env.ORCA_DEV_USER_DATA_PATH &&
    env.ELECTRON_RUN_AS_NODE !== '1' &&
    !isOrcadSidecarLaunch(env) &&
    env[BROWSER_SIDECAR_OWNER_ENV] !== '1' &&
    !hasExcludedArg(argv)
  )
}

function matchesActiveShipItRelaunchRequest(requestPath: string, realBundle: string): boolean {
  const raw = readJsonFileSync(requestPath)
  if (typeof raw !== 'object' || raw === null) {
    return false
  }
  if (!('launchAfterInstallation' in raw) || raw.launchAfterInstallation !== true) {
    return false
  }
  if (
    !('targetBundleURL' in raw) ||
    typeof raw.targetBundleURL !== 'string' ||
    !raw.targetBundleURL.startsWith('file://')
  ) {
    return false
  }
  let targetPath: string
  try {
    targetPath = fileURLToPath(raw.targetBundleURL)
  } catch {
    return false
  }
  return resolveRealPathSync(targetPath) === realBundle
}

function isFreshDesktopRestartCommit(
  record: ReturnType<typeof readServeParkRecordSync>,
  currentVersion: string,
  now: number
): record is NonNullable<ReturnType<typeof readServeParkRecordSync>> {
  if (
    !record ||
    record.phase !== 'commit' ||
    record.desktopRestart !== true ||
    record.committedAt === undefined ||
    !record.sourceVersion?.trim() ||
    !record.targetVersion?.trim() ||
    record.sourceVersion === record.targetVersion ||
    currentVersion !== record.sourceVersion ||
    record.bundleBefore === formatBundleIdentity(null)
  ) {
    return false
  }
  return (
    Number.isFinite(now) &&
    Number.isFinite(record.createdAt) &&
    Number.isFinite(record.committedAt) &&
    record.committedAt >= record.createdAt &&
    now >= record.createdAt &&
    now >= record.committedAt &&
    now - record.committedAt <= MAC_UPDATE_REOPEN_GUARD_MAX_AGE_MS
  )
}

/** Decide synchronously whether this packaged macOS launch collides with an active update restart. */
export function decideMacUpdateReopenGuard(
  input: MacUpdateReopenGuardInput
): MacUpdateReopenDecision {
  if (
    !isEligibleDesktopLaunch({
      platform: input.platform ?? process.platform,
      isPackaged: input.isPackaged ?? false,
      argv: input.argv ?? process.argv,
      env: input.env ?? process.env
    })
  ) {
    return 'continue'
  }

  const realBundle = resolveRealMacAppBundleSync(input.execPath ?? process.execPath)
  if (!realBundle) {
    return 'continue'
  }
  const homeDir = input.homeDir ?? homedir()
  const record = readServeParkRecordSync(
    bundleCoordinationDir(realBundle, macCoordinationRoot(homeDir))
  )
  const now = (input.now ?? Date.now)()
  if (!isFreshDesktopRestartCommit(record, input.currentVersion ?? '', now)) {
    return 'continue'
  }

  const bundleNow = readMacBundleIdentitySync(realBundle)
  if (
    bundleNow === formatBundleIdentity(null) ||
    bundleNow !== record.bundleBefore ||
    decideServeParkHold(record, { now, installerAlive: false, bundleNow }) !== 'hold'
  ) {
    return 'continue'
  }

  if (!matchesActiveShipItRelaunchRequest(shipItRequestPath(homeDir), realBundle)) {
    return 'continue'
  }

  // Recheck right before exit so a bundle swap that finished during validation admits immediately.
  return readMacBundleIdentitySync(realBundle) === record.bundleBefore
    ? 'exit-for-update'
    : 'continue'
}

/** Pre-ready packaged macOS sentinel: exit cleanly when an active update restart owns this bundle. */
export function exitIfMacUpdateRestartInProgress(): boolean {
  if (process.platform !== 'darwin' || !app.isPackaged) {
    return false
  }
  try {
    if (
      decideMacUpdateReopenGuard({
        platform: process.platform,
        isPackaged: app.isPackaged,
        argv: process.argv,
        env: process.env,
        execPath: process.execPath,
        currentVersion: app.getVersion()
      }) !== 'exit-for-update'
    ) {
      return false
    }
  } catch {
    return false
  }
  app.exit(0)
  return true
}
