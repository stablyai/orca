import { lstat, readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { hasControlChars } from './storage-admission-contract'
import {
  parseStorageAdmissionPolicyJson,
  type StorageAdmissionHostPolicy
} from './storage-admission-policy-parse'

export {
  parseStorageAdmissionPolicyJson,
  type StorageAdmissionHelperPolicy,
  type StorageAdmissionHostPolicy,
  type StorageAdmissionNativePolicy
} from './storage-admission-policy-parse'

export const STORAGE_ADMISSION_POLICY_PATH_ENV = 'ORCA_STORAGE_ADMISSION_POLICY_PATH'
export const STORAGE_ADMISSION_ENFORCED_ENV = 'ORCA_STORAGE_ADMISSION_ENFORCED'

const MAX_POLICY_FILE_BYTES = 32 * 1024
const POLICY_CACHE_TTL_MS = 2_000

export type LoadedStorageAdmissionPolicy =
  | { status: 'disabled' }
  | { status: 'enabled'; policy: StorageAdmissionHostPolicy; path: string }
  | { status: 'invalid'; safeReason: string; path: string }

function explicitHostPolicyPath(): string | null {
  const raw = process.env[STORAGE_ADMISSION_POLICY_PATH_ENV]?.trim()
  return raw && raw.length > 0 ? raw : null
}

function isHostEnforcementForced(): boolean {
  return process.env[STORAGE_ADMISSION_ENFORCED_ENV]?.trim() === '1'
}

export function hasExplicitHostStorageAdmissionConfig(): boolean {
  return explicitHostPolicyPath() !== null || isHostEnforcementForced()
}

let cachedPolicy: { loaded: LoadedStorageAdmissionPolicy; expiresAtMs: number } | null = null
let hostPolicyEverEnabled = false

export function resetStorageAdmissionPolicyCacheForTests(): void {
  cachedPolicy = null
  hostPolicyEverEnabled = false
}

/**
 * Zero-I/O host configuration check for spawn hot paths.
 * Activation is strictly explicit host env (`ORCA_STORAGE_ADMISSION_POLICY_PATH` /
 * `ORCA_STORAGE_ADMISSION_ENFORCED=1`). Never reads caller/workspace env or plugins.
 */
export function isHostStorageAdmissionConfiguredSync(): boolean {
  if (hasExplicitHostStorageAdmissionConfig() || hostPolicyEverEnabled) {
    return true
  }
  return cachedPolicy !== null && cachedPolicy.loaded.status !== 'disabled'
}

function isEnoentError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
}

type FileLoadResult =
  | LoadedStorageAdmissionPolicy
  | { status: 'missing'; path: string }
  | { status: 'explicitly_disabled'; path: string }

async function loadStorageAdmissionPolicyFileResult(
  path: string,
  signal?: AbortSignal
): Promise<FileLoadResult> {
  if (signal?.aborted) {
    return { status: 'invalid', path, safeReason: 'Storage admission policy load canceled' }
  }
  if (!isAbsolute(path) || hasControlChars(path)) {
    return {
      status: 'invalid',
      path,
      safeReason: 'Storage admission policy path must be a valid absolute path'
    }
  }
  let lstats: Awaited<ReturnType<typeof lstat>>
  try {
    lstats = await lstat(path)
  } catch (error) {
    if (isEnoentError(error)) {
      return { status: 'missing', path }
    }
    return {
      status: 'invalid',
      path,
      safeReason: 'Storage admission policy file could not be inspected'
    }
  }
  if (lstats.isSymbolicLink() || !lstats.isFile()) {
    return {
      status: 'invalid',
      path,
      safeReason: 'Storage admission policy must be a regular non-symlink file'
    }
  }
  if (lstats.size > MAX_POLICY_FILE_BYTES) {
    return {
      status: 'invalid',
      path,
      safeReason: 'Storage admission policy exceeds maximum size'
    }
  }
  if (process.platform !== 'win32') {
    if (typeof process.getuid === 'function') {
      const uid = process.getuid()
      if (lstats.uid !== uid && lstats.uid !== 0) {
        return {
          status: 'invalid',
          path,
          safeReason: 'Storage admission policy owner must be root or current user'
        }
      }
    }
    if ((lstats.mode & 0o002) !== 0) {
      return {
        status: 'invalid',
        path,
        safeReason: 'Storage admission policy must not be world-writable'
      }
    }
  }
  if (signal?.aborted) {
    return { status: 'invalid', path, safeReason: 'Storage admission policy load canceled' }
  }
  try {
    const content = await readFile(path, 'utf8')
    const parsed = parseStorageAdmissionPolicyJson(content)
    if (parsed.status === 'disabled') {
      return { status: 'explicitly_disabled', path }
    }
    if (parsed.status === 'invalid') {
      return { status: 'invalid', path, safeReason: parsed.safeReason }
    }
    return { status: 'enabled', path, policy: parsed.policy }
  } catch {
    return {
      status: 'invalid',
      path,
      safeReason: 'Storage admission policy file could not be read'
    }
  }
}

export async function loadStorageAdmissionPolicyFromFileAsync(
  path: string,
  signal?: AbortSignal
): Promise<LoadedStorageAdmissionPolicy> {
  const result = await loadStorageAdmissionPolicyFileResult(path, signal)
  if (result.status === 'missing' || result.status === 'explicitly_disabled') {
    return { status: 'disabled' }
  }
  return result
}

/**
 * Async host-local operator storage admission policy loader.
 * Single activation contract: explicit `ORCA_STORAGE_ADMISSION_POLICY_PATH` and/or
 * `ORCA_STORAGE_ADMISSION_ENFORCED=1` on the execution host. Unset hosts do zero I/O.
 * When `ORCA_STORAGE_ADMISSION_ENFORCED=1`, missing/unreadable/invalid/disabled policies fail closed.
 * When `ORCA_STORAGE_ADMISSION_ENFORCED` is unset, `enabled: false` stays disabled while `ENOENT`
 * fails closed if a policy path was configured or previously loaded as enabled in this process.
 */
export async function loadHostStorageAdmissionPolicyAsync(
  paths?: readonly string[],
  signal?: AbortSignal
): Promise<LoadedStorageAdmissionPolicy> {
  if (paths === undefined && cachedPolicy && performance.now() < cachedPolicy.expiresAtMs) {
    return cachedPolicy.loaded
  }
  const explicitPath = explicitHostPolicyPath()
  const enforced = isHostEnforcementForced()
  const explicitConfig = explicitPath !== null || enforced
  let resolved: LoadedStorageAdmissionPolicy
  if (paths === undefined && explicitPath === null) {
    resolved =
      enforced || hostPolicyEverEnabled
        ? {
            status: 'invalid',
            path: '<unset>',
            safeReason: enforced
              ? `${STORAGE_ADMISSION_POLICY_PATH_ENV} must be set when ${STORAGE_ADMISSION_ENFORCED_ENV}=1`
              : 'Storage admission policy path was removed after enablement'
          }
        : { status: 'disabled' }
  } else {
    const resolvedPaths = paths ?? (explicitPath ? [explicitPath] : [])
    let outcome: FileLoadResult = { status: 'missing', path: resolvedPaths[0] ?? '<unset>' }
    for (const path of resolvedPaths) {
      if (signal?.aborted) {
        return { status: 'invalid', path, safeReason: 'Storage admission policy load canceled' }
      }
      const candidate = await loadStorageAdmissionPolicyFileResult(path, signal)
      if (candidate.status !== 'missing') {
        outcome = candidate
        break
      }
      outcome = candidate
    }
    if (outcome.status === 'enabled') {
      resolved = outcome
      if (paths === undefined) {
        hostPolicyEverEnabled = true
      }
    } else if (outcome.status === 'invalid') {
      resolved = outcome
    } else if (outcome.status === 'explicitly_disabled') {
      resolved = enforced
        ? {
            status: 'invalid',
            path: outcome.path,
            safeReason: `Configured storage admission policy is disabled while ${STORAGE_ADMISSION_ENFORCED_ENV}=1`
          }
        : { status: 'disabled' }
    } else if (outcome.status === 'missing' && (explicitConfig || hostPolicyEverEnabled)) {
      resolved = {
        status: 'invalid',
        path: outcome.path,
        safeReason: explicitConfig
          ? 'Configured storage admission policy is missing'
          : 'Storage admission policy file disappeared after enablement'
      }
    } else {
      resolved = { status: 'disabled' }
    }
  }
  if (paths === undefined) {
    cachedPolicy = { loaded: resolved, expiresAtMs: performance.now() + POLICY_CACHE_TTL_MS }
  }
  return resolved
}
