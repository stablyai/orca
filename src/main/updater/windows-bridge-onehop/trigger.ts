import type { AuthInfo } from 'electron'
import type { UpdateInfo } from 'electron-updater'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isPerfPrereleaseAppVersion } from '../../../shared/app-lifecycle/identity/app-version'
import type { AutomaticUpdateMode } from '../../../shared/updater/automatic-update-mode'
import {
  daemonProtocolDowngradeError,
  readManifestDaemonProtocolVersion
} from '../../../shared/updater/daemon-protocol-downgrade'
import { getVersionChannel, hasDedicatedReleaseRepo } from '../../../shared/updater/release-channel'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import type { ElectronAutoUpdater } from '../electron-updater-loader'
import { compareVersions, isValidVersion } from '../releases/updater-fallback'
import {
  isTeamUpdatesDisabled,
  requiredMinimumVersion,
  teamAllowsUpdate,
  type TeamUpdatePolicy
} from '../releases/updater-release-policy'
import { getUnsupportedSystemUpdate } from '../releases/updater-system-requirement'
import {
  errorDetail,
  WINDOWS_BRIDGE_ONEHOP_MAX_ATTEMPTS,
  WINDOWS_BRIDGE_ONEHOP_STATE_FILENAME,
  WINDOWS_SIGNING_BRIDGE_FLOOR
} from './config'

export type WindowsBridgeOneHopState = {
  bridgeVersion: string
  attempts: number
}

export type OneHopProxyLoginListener = (
  authInfo: AuthInfo,
  callback: (username: string, password: string) => void
) => void

export type DefaultOneHopCancellationToken = NonNullable<
  Parameters<ElectronAutoUpdater['downloadUpdate']>[0]
>

export type OneHopAutoUpdater<
  TToken extends { cancel: () => void } = DefaultOneHopCancellationToken
> = Pick<
  ElectronAutoUpdater,
  | 'autoDownload'
  | 'allowDowngrade'
  | 'disableDifferentialDownload'
  | 'autoInstallOnAppQuit'
  | 'autoRunAppAfterInstall'
  | 'allowPrerelease'
  | 'logger'
  | 'setFeedURL'
  | 'quitAndInstall'
> & {
  checkForUpdates: () => Promise<{
    isUpdateAvailable?: boolean
    updateInfo?: UpdateInfo
    cancellationToken?: TToken
  } | null>
  downloadUpdate: (cancellationToken?: TToken) => Promise<string[]>
  on: {
    (
      event: 'download-progress',
      listener: (progress: { percent: number; total?: number; transferred?: number }) => void
    ): unknown
    (event: 'error', listener: (error: Error) => void): unknown
    (event: 'login', listener: OneHopProxyLoginListener): unknown
  }
  off: {
    (
      event: 'download-progress',
      listener: (progress: { percent: number; total?: number; transferred?: number }) => void
    ): unknown
    (event: 'error', listener: (error: Error) => void): unknown
    (event: 'login', listener: OneHopProxyLoginListener): unknown
  }
}

export type WindowsBridgeOneHopOutcome =
  | 'no-update'
  | 'offline-or-unavailable'
  | 'download-failed'
  | 'timeout'
  | 'install-failed'
  | 'error'

export type OneHopRunResult =
  | { action: 'installing'; targetVersion: string }
  | {
      action: 'continue'
      reason: OneHopSkipReason | WindowsBridgeOneHopOutcome | 'state-write-failed'
    }

export type OneHopSkipReason =
  | 'non-desktop'
  | 'invalid-current-version'
  | 'dev-channel-build'
  | 'below-bridge-floor'
  | 'no-origin'
  | 'origin-at-or-above-floor'
  | 'not-an-upgrade'
  | 'team-updates-disabled'
  | 'updates-disabled'
  | 'loop-guard'

export type OneHopEligibilityDecision =
  | { eligible: true; fromVersion: string; priorAttempts: number }
  | { eligible: false; reason: OneHopSkipReason }

export type OneHopEligibilityInput = {
  isOrcadSidecar: boolean
  currentVersion: string
  originVersion: string | null
  teamPolicy?: TeamUpdatePolicy
  automaticUpdateMode: AutomaticUpdateMode
  persistedState: WindowsBridgeOneHopState | null
}

const MAX_STATE_FILE_BYTES = 4_096

export function oneHopStateFilePath(userDataPath: string): string {
  return join(userDataPath, WINDOWS_BRIDGE_ONEHOP_STATE_FILENAME)
}

function parseOneHopState(raw: string): WindowsBridgeOneHopState | null {
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null) {
    return null
  }
  const bridgeVersion: unknown = Reflect.get(parsed, 'bridgeVersion')
  const attempts: unknown = Reflect.get(parsed, 'attempts')
  if (
    typeof bridgeVersion !== 'string' ||
    typeof attempts !== 'number' ||
    !Number.isInteger(attempts) ||
    attempts < 0
  ) {
    return null
  }
  return { bridgeVersion, attempts }
}

export async function readOneHopState(
  userDataPath: string
): Promise<WindowsBridgeOneHopState | null> {
  if (!userDataPath) {
    return null
  }
  try {
    const raw = await readFile(oneHopStateFilePath(userDataPath), 'utf8')
    if (Buffer.byteLength(raw, 'utf8') > MAX_STATE_FILE_BYTES) {
      return null
    }
    return parseOneHopState(raw)
  } catch {
    return null
  }
}

/** Atomic write so a crash mid-install never leaves a half-written loop guard. */
export async function writeOneHopState(
  userDataPath: string,
  state: WindowsBridgeOneHopState
): Promise<boolean> {
  if (!userDataPath) {
    return false
  }
  const filePath = oneHopStateFilePath(userDataPath)
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  try {
    await mkdir(dirname(filePath), { recursive: true })
    await writeFile(tempPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    await rename(tempPath, filePath)
    return true
  } catch {
    await rm(tempPath, { force: true }).catch(() => {})
    return false
  }
}

export function evaluateOneHopEligibility(
  input: OneHopEligibilityInput
): OneHopEligibilityDecision {
  if (input.isOrcadSidecar) {
    return { eligible: false, reason: 'non-desktop' }
  }
  if (!isValidVersion(input.currentVersion)) {
    return { eligible: false, reason: 'invalid-current-version' }
  }
  const channel = getVersionChannel(input.currentVersion)
  if (
    !channel ||
    hasDedicatedReleaseRepo(channel) ||
    isPerfPrereleaseAppVersion(input.currentVersion)
  ) {
    return { eligible: false, reason: 'dev-channel-build' }
  }
  if (compareVersions(input.currentVersion, WINDOWS_SIGNING_BRIDGE_FLOOR) < 0) {
    return { eligible: false, reason: 'below-bridge-floor' }
  }
  if (!input.originVersion || !isValidVersion(input.originVersion)) {
    return { eligible: false, reason: 'no-origin' }
  }
  if (compareVersions(input.originVersion, WINDOWS_SIGNING_BRIDGE_FLOOR) >= 0) {
    return { eligible: false, reason: 'origin-at-or-above-floor' }
  }
  if (compareVersions(input.originVersion, input.currentVersion) >= 0) {
    return { eligible: false, reason: 'not-an-upgrade' }
  }
  if (isTeamUpdatesDisabled(input.teamPolicy, input.currentVersion)) {
    return { eligible: false, reason: 'team-updates-disabled' }
  }
  const teamRequiresUpdate =
    input.teamPolicy?.forceUpdates === true ||
    requiredMinimumVersion(input.teamPolicy, input.currentVersion) !== undefined
  if (input.automaticUpdateMode === 'off' && !teamRequiresUpdate) {
    return { eligible: false, reason: 'updates-disabled' }
  }
  const priorAttempts =
    input.persistedState?.bridgeVersion === input.currentVersion ? input.persistedState.attempts : 0
  if (priorAttempts >= WINDOWS_BRIDGE_ONEHOP_MAX_ATTEMPTS) {
    return { eligible: false, reason: 'loop-guard' }
  }
  return { eligible: true, fromVersion: input.originVersion, priorAttempts }
}

export function validateOneHopUpdateInfo(
  info: UpdateInfo,
  currentVersion: string,
  teamPolicy: TeamUpdatePolicy | undefined,
  approvedTags: readonly string[]
): string | null {
  if (!info.version || !isValidVersion(info.version)) {
    return 'invalid-target-version'
  }
  if (compareVersions(info.version, currentVersion) <= 0) {
    return 'not-newer'
  }
  if (
    !teamAllowsUpdate(
      teamPolicy,
      { policy: teamPolicy, tags: approvedTags },
      currentVersion,
      info.version,
      true
    )
  ) {
    return 'team-policy-disallowed'
  }
  const daemonProtocolError = daemonProtocolDowngradeError({
    runningVersion: currentVersion,
    runningProtocol: PROTOCOL_VERSION,
    targetVersion: info.version,
    targetProtocol: readManifestDaemonProtocolVersion(info)
  })
  if (daemonProtocolError) {
    return daemonProtocolError.message
  }
  return getUnsupportedSystemUpdate(info, currentVersion) ? 'unsupported-system' : null
}

export function invokeInstallAndAwaitQuit(
  updater: { quitAndInstall: (isSilent?: boolean, isForceRunAfter?: boolean) => void },
  hooks: {
    subscribeBeforeQuit: (listener: () => void) => () => void
    setStartupUpdateInstallInProgress: (active: boolean) => void
    armExitWatchdog: () => void
  },
  handoffTimeoutMs: number,
  setErrorSink: (sink: ((message: string) => void) | null) => void
): Promise<{ committed: boolean; error: string | null }> {
  return new Promise((resolve) => {
    let settled = false
    let error: string | null = null
    let handoffTimer: ReturnType<typeof setTimeout> | null = null
    const unsubscribeBeforeQuit = hooks.subscribeBeforeQuit(() => finish(true))
    const finish = (committed: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      setErrorSink(null)
      unsubscribeBeforeQuit()
      if (handoffTimer) {
        clearTimeout(handoffTimer)
      }
      resolve({ committed, error })
    }
    setErrorSink((message) => {
      error = message
      finish(false)
    })
    handoffTimer = setTimeout(() => finish(false), handoffTimeoutMs)
    handoffTimer.unref?.()
    hooks.setStartupUpdateInstallInProgress(true)
    hooks.armExitWatchdog()
    try {
      // Non-silent (matches manual Update click) + forceRunAfter (--force-run) so NSIS shows progress and relaunches X.
      updater.quitAndInstall(false, true)
    } catch (err) {
      error = errorDetail(err)
      finish(false)
    }
  })
}
