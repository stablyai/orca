import { app } from 'electron'
import { homedir } from 'node:os'
import { join } from 'node:path'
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
import { CLI_COMMAND_NAMES } from '../../startup/cli-launch/cli-command-names'
import { getCliLaunchArgs } from '../../startup/cli-launch/cli-launch-redirect'
import { documentPathsFromArguments } from '../../startup/open-routing/os-opened-documents'
import { argvRequestsServeMode } from '../../startup/serve-launch/serve-mode-argv'
import { isOrcadSidecarLaunch } from '../../window/activation/foreground-activation-policy'
import { shipItRequestPath } from './shipit-leftover-recovery'

/** Hard cap so an interrupted macOS update never blocks reopening past a short handoff window. */
export const MAC_UPDATE_REOPEN_GUARD_MAX_AGE_MS = 90_000

const CLI_EARLY_EXIT_FLAGS = new Set(['--help', '-h', '--version', '-v'])

export type MacUpdateReopenDecision = 'continue' | 'exit-for-update'

export type MacUpdateReopenGuardInput = {
  platform?: NodeJS.Platform
  isPackaged?: boolean
  argv?: readonly string[]
  env?: NodeJS.ProcessEnv
  execPath?: string
  resourcesPath?: string
  currentVersion?: string
  homeDir?: string
  macUserDataRoot?: string
  shipItRequestFilePath?: string
  now?: () => number
}

function hasExplicitProfileOrPayloadArg(
  argv: readonly string[],
  platform: NodeJS.Platform
): boolean {
  const args = argv.slice(1)
  if (documentPathsFromArguments(args, platform).length > 0) {
    return true
  }
  for (const arg of args) {
    if (
      arg === '--' ||
      arg === '--user-data-dir' ||
      arg.startsWith('--user-data-dir=') ||
      arg === PROFILE_STATE_RECOVERY_FLAG ||
      arg === PROFILE_STATE_DESKTOP_RECOVERY_FLAG ||
      CLI_EARLY_EXIT_FLAGS.has(arg) ||
      arg.includes('://') ||
      (arg.length > 0 && !arg.startsWith('-'))
    ) {
      return true
    }
  }
  return false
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

function isEligibleDesktopLaunch(input: {
  platform: NodeJS.Platform
  isPackaged: boolean
  argv: readonly string[]
  env: NodeJS.ProcessEnv
  resourcesPath: string | undefined
}): boolean {
  const { platform, isPackaged, argv, env, resourcesPath } = input
  if (
    platform !== 'darwin' ||
    !isPackaged ||
    Boolean(env.ORCA_E2E_USER_DATA_DIR) ||
    Boolean(env.ORCA_DEV_USER_DATA_PATH) ||
    env.ELECTRON_RUN_AS_NODE === '1' ||
    isOrcadSidecarLaunch(env) ||
    env[BROWSER_SIDECAR_OWNER_ENV] === '1' ||
    argvRequestsServeMode(argv) ||
    hasExplicitProfileOrPayloadArg(argv, platform)
  ) {
    return false
  }
  if (!resourcesPath) {
    return true
  }
  const cliEntry = join(resourcesPath, 'app.asar.unpacked', 'out', 'cli', 'index.js')
  return (
    getCliLaunchArgs([...argv], cliEntry, {
      platform,
      isPackaged,
      commandNames: CLI_COMMAND_NAMES
    }) === null
  )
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
    !record.sourceVersion ||
    !record.targetVersion ||
    record.sourceVersion === record.targetVersion ||
    currentVersion !== record.sourceVersion ||
    record.bundleBefore === formatBundleIdentity(null)
  ) {
    return false
  }
  const commitTime = record.committedAt ?? record.createdAt
  return (
    Number.isFinite(now) &&
    Number.isFinite(record.createdAt) &&
    Number.isFinite(commitTime) &&
    commitTime >= record.createdAt &&
    now >= record.createdAt &&
    now >= commitTime &&
    now - commitTime <= MAC_UPDATE_REOPEN_GUARD_MAX_AGE_MS
  )
}

/** Decide synchronously whether this packaged macOS launch collides with an active update restart. */
export function decideMacUpdateReopenGuard(
  input: MacUpdateReopenGuardInput
): MacUpdateReopenDecision {
  const eligible = isEligibleDesktopLaunch({
    platform: input.platform ?? process.platform,
    isPackaged: input.isPackaged ?? false,
    argv: input.argv ?? process.argv,
    env: input.env ?? process.env,
    resourcesPath: input.resourcesPath ?? process.resourcesPath
  })
  if (!eligible) {
    return 'continue'
  }

  const realBundle = resolveRealMacAppBundleSync(input.execPath ?? process.execPath)
  if (!realBundle) {
    return 'continue'
  }
  const homeDir = input.homeDir ?? homedir()
  const macUserDataRoot = input.macUserDataRoot ?? macCoordinationRoot(homeDir)
  const record = readServeParkRecordSync(bundleCoordinationDir(realBundle, macUserDataRoot))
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

  const requestPath = input.shipItRequestFilePath ?? shipItRequestPath(homeDir)
  if (!matchesActiveShipItRelaunchRequest(requestPath, realBundle)) {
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
        resourcesPath: process.resourcesPath,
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
