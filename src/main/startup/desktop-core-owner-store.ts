// COMPAT(desktop-core-owner): internal startup switch; delete with the main-owned path at flip.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  DesktopCoreOwnerDisabledAfterFailure,
  DesktopCoreOwnerStatus
} from '../../shared/backend/desktop-core-owner-contract'
import {
  getDesktopCoreOwner,
  readDesktopCoreOwnerEnvOverride,
  setDesktopCoreOwnerForProcess,
  type DesktopCoreOwner
} from '../../shared/backend/desktop-core-owner-switch'
import { durableWriteTempPath, writeFileDurableSync } from '../filesystem/durable-file-write'

export const DESKTOP_CORE_OWNER_FILE = 'desktop-core-owner.json'
export const DESKTOP_CORE_OWNER_VERSION = 1
const CRASH_LOOP_ATTEMPT_LIMIT = 2

type PendingBootRecord = { appVersion: string; attempts: number }

export type DesktopCoreOwnerRecord = {
  version: typeof DESKTOP_CORE_OWNER_VERSION
  enabled: boolean
  pendingBoot?: PendingBootRecord
  disabledAfterFailure?: DesktopCoreOwnerDisabledAfterFailure
}

type DesktopCoreOwnerStoreState = {
  userDataPath: string
  appVersion: string
  isServeMode: boolean
  appliedOwner: DesktopCoreOwner
  configuredEnabled: boolean
  envOverride: DesktopCoreOwner | null
  disabledAfterFailure: DesktopCoreOwnerDisabledAfterFailure | null
  pendingBootActive: boolean
}

export type InitializeDesktopCoreOwnerOptions = {
  userDataPath: string
  appVersion: string
  isServeMode: boolean
  env?: Record<string, string | undefined>
  now?: () => number
}

let storeState: DesktopCoreOwnerStoreState | null = null

function recordPath(userDataPath: string): string {
  return join(userDataPath, DESKTOP_CORE_OWNER_FILE)
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parsePendingBoot(value: unknown): PendingBootRecord | undefined {
  if (!isObjectRecord(value)) {
    return undefined
  }
  const { appVersion, attempts } = value
  if (
    typeof appVersion === 'string' &&
    appVersion.length > 0 &&
    typeof attempts === 'number' &&
    Number.isInteger(attempts) &&
    attempts >= 1
  ) {
    return { appVersion, attempts }
  }
  return undefined
}

function parseDisabledAfterFailure(
  value: unknown
): DesktopCoreOwnerDisabledAfterFailure | undefined {
  if (!isObjectRecord(value)) {
    return undefined
  }
  const { appVersion, reason, at } = value
  if (
    typeof appVersion === 'string' &&
    appVersion.length > 0 &&
    (reason === 'startup_crash_loop' || reason === 'backend_unavailable') &&
    typeof at === 'number' &&
    Number.isFinite(at)
  ) {
    return { appVersion, reason, at }
  }
  return undefined
}

function defaultRecord(): DesktopCoreOwnerRecord {
  return { version: DESKTOP_CORE_OWNER_VERSION, enabled: false }
}

function readRecord(userDataPath: string): DesktopCoreOwnerRecord {
  try {
    const parsed: unknown = JSON.parse(readFileSync(recordPath(userDataPath), 'utf-8'))
    if (
      !isObjectRecord(parsed) ||
      parsed.version !== DESKTOP_CORE_OWNER_VERSION ||
      typeof parsed.enabled !== 'boolean'
    ) {
      return defaultRecord()
    }
    const pendingBoot = parsePendingBoot(parsed.pendingBoot)
    const disabledAfterFailure = parseDisabledAfterFailure(parsed.disabledAfterFailure)
    return {
      version: DESKTOP_CORE_OWNER_VERSION,
      enabled: parsed.enabled,
      ...(pendingBoot ? { pendingBoot } : {}),
      ...(disabledAfterFailure ? { disabledAfterFailure } : {})
    }
  } catch {
    return defaultRecord()
  }
}

function writeRecord(userDataPath: string, record: DesktopCoreOwnerRecord): void {
  const filePath = recordPath(userDataPath)
  writeFileDurableSync(
    durableWriteTempPath(filePath),
    filePath,
    `${JSON.stringify(record, null, 2)}\n`
  )
}

function writeRecordBestEffort(userDataPath: string, record: DesktopCoreOwnerRecord): boolean {
  try {
    writeRecord(userDataPath, record)
    return true
  } catch (error) {
    console.warn('[desktop-core-owner] Failed to write desktop-core-owner.json:', error)
    return false
  }
}

function buildStatus(current: DesktopCoreOwnerStoreState): DesktopCoreOwnerStatus {
  return {
    appliedOwner: current.appliedOwner,
    configuredEnabled: current.configuredEnabled,
    envOverride: current.envOverride,
    disabledAfterFailure: current.disabledAfterFailure,
    restartRequired:
      current.envOverride === null &&
      (current.configuredEnabled ? 'backend' : 'main') !== current.appliedOwner
  }
}

function latchStartupState(next: DesktopCoreOwnerStoreState): DesktopCoreOwnerStatus {
  setDesktopCoreOwnerForProcess(next.appliedOwner)
  storeState = next
  return buildStatus(next)
}

export function initializeDesktopCoreOwnerForStartup(
  options: InitializeDesktopCoreOwnerOptions
): DesktopCoreOwnerStatus {
  const now = options.now ?? Date.now
  const envOverride = readDesktopCoreOwnerEnvOverride(options.env)
  const base = {
    userDataPath: options.userDataPath,
    appVersion: options.appVersion,
    isServeMode: options.isServeMode,
    envOverride
  }

  if (options.isServeMode) {
    return latchStartupState({
      ...base,
      appliedOwner: 'main',
      configuredEnabled: false,
      disabledAfterFailure: null,
      pendingBootActive: false
    })
  }

  const record = readRecord(options.userDataPath)
  if (envOverride !== null || !record.enabled) {
    return latchStartupState({
      ...base,
      appliedOwner: envOverride ?? 'main',
      configuredEnabled: record.enabled,
      disabledAfterFailure: record.disabledAfterFailure ?? null,
      pendingBootActive: false
    })
  }

  const priorAttempts =
    record.pendingBoot?.appVersion === options.appVersion ? record.pendingBoot.attempts : 0
  if (priorAttempts >= CRASH_LOOP_ATTEMPT_LIMIT) {
    const failure: DesktopCoreOwnerDisabledAfterFailure = {
      appVersion: options.appVersion,
      reason: 'startup_crash_loop',
      at: now()
    }
    writeRecordBestEffort(options.userDataPath, {
      version: DESKTOP_CORE_OWNER_VERSION,
      enabled: false,
      disabledAfterFailure: failure
    })
    return latchStartupState({
      ...base,
      appliedOwner: 'main',
      configuredEnabled: false,
      disabledAfterFailure: failure,
      pendingBootActive: false
    })
  }

  const persisted = writeRecordBestEffort(options.userDataPath, {
    version: DESKTOP_CORE_OWNER_VERSION,
    enabled: true,
    pendingBoot: { appVersion: options.appVersion, attempts: priorAttempts + 1 }
  })
  return latchStartupState({
    ...base,
    appliedOwner: persisted ? 'backend' : 'main',
    configuredEnabled: persisted,
    disabledAfterFailure: null,
    pendingBootActive: persisted
  })
}

function clearPendingBootIfActive(): void {
  if (!storeState || !storeState.pendingBootActive || storeState.envOverride !== null) {
    return
  }
  storeState.pendingBootActive = false
  writeRecordBestEffort(storeState.userDataPath, {
    version: DESKTOP_CORE_OWNER_VERSION,
    enabled: storeState.configuredEnabled,
    ...(storeState.disabledAfterFailure
      ? { disabledAfterFailure: storeState.disabledAfterFailure }
      : {})
  })
}

export function markDesktopCoreOwnerBackendReady(): void {
  clearPendingBootIfActive()
}

export function clearDesktopCoreOwnerPendingBootOnCleanQuit(): void {
  clearPendingBootIfActive()
}

export function disableDesktopCoreOwnerAfterBackendUnavailable(
  now: () => number = Date.now
): boolean {
  if (
    !storeState ||
    storeState.isServeMode ||
    storeState.envOverride !== null ||
    storeState.appliedOwner !== 'backend' ||
    storeState.disabledAfterFailure?.reason === 'backend_unavailable'
  ) {
    return false
  }
  const failure: DesktopCoreOwnerDisabledAfterFailure = {
    appVersion: storeState.appVersion,
    reason: 'backend_unavailable',
    at: now()
  }
  storeState.configuredEnabled = false
  storeState.pendingBootActive = false
  storeState.disabledAfterFailure = failure
  writeRecordBestEffort(storeState.userDataPath, {
    version: DESKTOP_CORE_OWNER_VERSION,
    enabled: false,
    disabledAfterFailure: failure
  })
  return true
}

export function getDesktopCoreOwnerStatus(): DesktopCoreOwnerStatus {
  if (!storeState) {
    return {
      appliedOwner: getDesktopCoreOwner(),
      configuredEnabled: false,
      envOverride: readDesktopCoreOwnerEnvOverride(),
      disabledAfterFailure: null,
      restartRequired: false
    }
  }
  return buildStatus(storeState)
}

export function setDesktopCoreOwnerEnabled(enabled: boolean): DesktopCoreOwnerStatus {
  if (!storeState) {
    throw new Error('Desktop core owner store is not initialized')
  }
  if (storeState.isServeMode) {
    throw new Error('Desktop core owner setting is unavailable in serve mode')
  }
  if (storeState.envOverride !== null) {
    return buildStatus(storeState)
  }
  writeRecord(storeState.userDataPath, { version: DESKTOP_CORE_OWNER_VERSION, enabled })
  storeState.configuredEnabled = enabled
  storeState.pendingBootActive = false
  storeState.disabledAfterFailure = null
  return buildStatus(storeState)
}

export function resetDesktopCoreOwnerStoreForTests(): void {
  storeState = null
  setDesktopCoreOwnerForProcess(null)
}
