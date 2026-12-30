import { app } from 'electron'
import { statSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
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
  macCoordinationRoot,
  parkRecordPath
} from '#shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import {
  readJsonFileSync,
  readMacBundleIdentitySync,
  readServeParkRecordSync,
  resolveRealMacAppBundleSync,
  resolveRealPathSync
} from '#shared/remote-runtime/serve-supervisor/serve-bundle-park'
import { relaunchWithoutNoNewPrivs } from '../../startup/quit/relaunch-without-no-new-privs'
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

export type MacUpdateReopenDecision =
  | 'continue'
  | 'exit-for-update'
  /** The installer reopened the updated app without the data folder it was restarted from. */
  | { reopenUserDataDir: string; parkPath: string }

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
  const argv = input.argv ?? process.argv
  if (
    !isEligibleDesktopLaunch({
      platform: input.platform ?? process.platform,
      isPackaged: input.isPackaged ?? false,
      argv,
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
  const parkDir = bundleCoordinationDir(realBundle, macCoordinationRoot(homeDir))
  const record = readServeParkRecordSync(parkDir)
  const now = (input.now ?? Date.now)()
  if (!isFreshDesktopRestartCommit(record, now)) {
    return 'continue'
  }
  if (input.currentVersion === record.targetVersion) {
    const { userDataDir } = record
    // The installer passes no arguments; `orca open` marks its default-profile launch with one.
    return argv.length === 1 &&
      userDataDir &&
      isAbsolute(userDataDir) &&
      statSync(userDataDir, { throwIfNoEntry: false })?.isDirectory()
      ? { reopenUserDataDir: userDataDir, parkPath: parkRecordPath(parkDir) }
      : 'continue'
  }
  if (input.currentVersion !== record.sourceVersion) {
    return 'continue'
  }

  if (!matchesActiveShipItRelaunchRequest(shipItRequestPath(homeDir), realBundle)) {
    return 'continue'
  }

  // Read last so a bundle swap that finished during validation admits immediately.
  const bundleNow = readMacBundleIdentitySync(realBundle)
  return bundleNow === record.bundleBefore &&
    decideServeParkHold(record, { now, installerAlive: false, bundleNow }) === 'hold'
    ? 'exit-for-update'
    : 'continue'
}

/** Pre-ready packaged macOS sentinel: exit for an active update restart, or to finish one in its data folder. */
export function exitIfMacUpdateRestartInProgress(): boolean {
  if (process.platform !== 'darwin' || !app.isPackaged) {
    return false
  }
  try {
    const decision = decideMacUpdateReopenGuard({
      platform: process.platform,
      isPackaged: app.isPackaged,
      argv: process.argv,
      env: process.env,
      execPath: process.execPath,
      currentVersion: app.getVersion()
    })
    if (decision === 'continue') {
      return false
    }
    if (decision !== 'exit-for-update') {
      if (!relaunchWithoutNoNewPrivs({ args: [`--user-data-dir=${decision.reopenUserDataDir}`] })) {
        return false
      }
      // One-shot: a later launch without the switch means the default profile again.
      void rm(decision.parkPath, { force: true })
        .catch(() => {})
        .finally(() => app.exit(0))
      return true
    }
  } catch {
    return false
  }
  app.exit(0)
  return true
}
