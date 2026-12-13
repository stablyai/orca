import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isPerfPrereleaseAppVersion } from '../../../shared/app-lifecycle/identity/app-version'
import type { AutomaticUpdateMode } from '../../../shared/updater/automatic-update-mode'
import { getVersionChannel, hasDedicatedReleaseRepo } from '../../../shared/updater/release-channel'
import { compareVersions, isValidVersion } from '../releases/updater-fallback'
import {
  isTeamUpdatesDisabled,
  requiredMinimumVersion,
  type TeamUpdatePolicy
} from '../releases/updater-release-policy'
import {
  WINDOWS_BRIDGE_ONEHOP_MAX_ATTEMPTS,
  WINDOWS_BRIDGE_ONEHOP_STATE_FILENAME,
  WINDOWS_SIGNING_BRIDGE_FLOOR,
  WINDOWS_UPDATE_ORIGIN_FILENAME
} from './config'

export type WindowsBridgeOneHopOutcome =
  | 'started'
  | 'no-update'
  | 'offline-or-unavailable'
  | 'download-failed'
  | 'timeout'
  | 'user-closed'
  | 'installing'
  | 'install-failed'
  | 'error'

export type WindowsBridgeOneHopState = {
  version: 1
  bridgeVersion: string
  fromVersion: string
  attempts: number
  lastAttemptAt: number
  lastOutcome: WindowsBridgeOneHopOutcome
}

export type OneHopSkipReason =
  | 'disabled'
  | 'non-windows'
  | 'unpackaged'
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
  enabled: boolean
  platform: NodeJS.Platform
  isPackaged: boolean
  isServeMode: boolean
  isOrcadSidecar: boolean
  currentVersion: string
  originVersion: string | null
  teamPolicy?: TeamUpdatePolicy
  automaticUpdateMode: AutomaticUpdateMode
  persistedState: WindowsBridgeOneHopState | null
  bridgeFloor?: string
  maxAttempts?: number
}

const MAX_ORIGIN_FILE_BYTES = 128
const MAX_STATE_FILE_BYTES = 4_096

export function readWindowsUpdateOrigin(resourcesPath: string): string | null {
  if (!resourcesPath) {
    return null
  }
  const originPath = join(resourcesPath, WINDOWS_UPDATE_ORIGIN_FILENAME)
  try {
    if (!existsSync(originPath)) {
      return null
    }
    const raw = readFileSync(originPath, 'utf8')
    if (Buffer.byteLength(raw, 'utf8') > MAX_ORIGIN_FILE_BYTES) {
      return null
    }
    const trimmed = raw.trim()
    return isValidVersion(trimmed) ? trimmed : null
  } catch {
    return null
  }
}

export function oneHopStateFilePath(userDataPath: string): string {
  return join(userDataPath, WINDOWS_BRIDGE_ONEHOP_STATE_FILENAME)
}

const VALID_OUTCOMES: ReadonlySet<WindowsBridgeOneHopOutcome> = new Set([
  'started',
  'no-update',
  'offline-or-unavailable',
  'download-failed',
  'timeout',
  'user-closed',
  'installing',
  'install-failed',
  'error'
])

function isValidOutcome(value: unknown): value is WindowsBridgeOneHopOutcome {
  for (const candidate of VALID_OUTCOMES) {
    if (candidate === value) {
      return true
    }
  }
  return false
}

function parseOneHopState(raw: string): WindowsBridgeOneHopState | null {
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null) {
    return null
  }
  const version: unknown = Reflect.get(parsed, 'version')
  const bridgeVersion: unknown = Reflect.get(parsed, 'bridgeVersion')
  const fromVersion: unknown = Reflect.get(parsed, 'fromVersion')
  const attempts: unknown = Reflect.get(parsed, 'attempts')
  const lastAttemptAt: unknown = Reflect.get(parsed, 'lastAttemptAt')
  const lastOutcome: unknown = Reflect.get(parsed, 'lastOutcome')
  if (
    version !== 1 ||
    typeof bridgeVersion !== 'string' ||
    typeof fromVersion !== 'string' ||
    typeof attempts !== 'number' ||
    !Number.isInteger(attempts) ||
    attempts < 0 ||
    typeof lastAttemptAt !== 'number' ||
    !Number.isFinite(lastAttemptAt) ||
    !isValidOutcome(lastOutcome)
  ) {
    return null
  }
  return {
    version: 1,
    bridgeVersion,
    fromVersion,
    attempts,
    lastAttemptAt,
    lastOutcome
  }
}

export function readOneHopState(userDataPath: string): WindowsBridgeOneHopState | null {
  if (!userDataPath) {
    return null
  }
  const filePath = oneHopStateFilePath(userDataPath)
  try {
    if (!existsSync(filePath)) {
      return null
    }
    const raw = readFileSync(filePath, 'utf8')
    if (Buffer.byteLength(raw, 'utf8') > MAX_STATE_FILE_BYTES) {
      return null
    }
    return parseOneHopState(raw)
  } catch {
    return null
  }
}

/** Atomic write so a crash mid-install never leaves a half-written loop guard. */
export function writeOneHopState(userDataPath: string, state: WindowsBridgeOneHopState): boolean {
  if (!userDataPath) {
    return false
  }
  const filePath = oneHopStateFilePath(userDataPath)
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(tempPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    renameSync(tempPath, filePath)
    return true
  } catch {
    try {
      rmSync(tempPath, { force: true })
    } catch {
      // Best-effort cleanup of temp file.
    }
    return false
  }
}

export function evaluateOneHopEligibility(
  input: OneHopEligibilityInput
): OneHopEligibilityDecision {
  const bridgeFloor = input.bridgeFloor ?? WINDOWS_SIGNING_BRIDGE_FLOOR
  const maxAttempts = input.maxAttempts ?? WINDOWS_BRIDGE_ONEHOP_MAX_ATTEMPTS

  if (!input.enabled) {
    return { eligible: false, reason: 'disabled' }
  }
  if (input.platform !== 'win32') {
    return { eligible: false, reason: 'non-windows' }
  }
  if (!input.isPackaged) {
    return { eligible: false, reason: 'unpackaged' }
  }
  if (input.isServeMode || input.isOrcadSidecar) {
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
  if (compareVersions(input.currentVersion, bridgeFloor) < 0) {
    return { eligible: false, reason: 'below-bridge-floor' }
  }
  if (!input.originVersion || !isValidVersion(input.originVersion)) {
    return { eligible: false, reason: 'no-origin' }
  }
  if (compareVersions(input.originVersion, bridgeFloor) >= 0) {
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
    input.persistedState && input.persistedState.bridgeVersion === input.currentVersion
      ? input.persistedState.attempts
      : 0
  if (priorAttempts >= maxAttempts) {
    return { eligible: false, reason: 'loop-guard' }
  }

  return {
    eligible: true,
    fromVersion: input.originVersion,
    priorAttempts
  }
}
