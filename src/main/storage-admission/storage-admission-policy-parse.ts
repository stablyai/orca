import { isAbsolute } from 'node:path'
import {
  DEFAULT_STORAGE_ADMISSION_DEADLINE_MS,
  MAX_STORAGE_ADMISSION_DEADLINE_MS,
  STORAGE_ADMISSION_OUTPUT_KINDS,
  hasControlChars,
  type StorageAdmissionCanonicalRoots,
  type StorageAdmissionEnvMappings,
  type StorageAdmissionOutputKind
} from './storage-admission-contract'
import { isValidCanonicalAbsolutePath } from './storage-admission-validation'

export type StorageAdmissionHelperPolicy = {
  kind: 'helper'
  executable: string
  args?: readonly string[]
  envAllowlist?: readonly string[]
}

export type StorageAdmissionNativePolicy = {
  kind: 'native'
  roots: StorageAdmissionCanonicalRoots
  requireSeparateMount?: boolean
  expectedUid?: number
}

export type StorageAdmissionHostPolicy = {
  schemaVersion: 1
  enabled: true
  deadlineMs: number
  /** Defaults to true so recovery shells and plain control turns remain accessible. */
  allowControlRecoveryBypass: boolean
  envMappings?: StorageAdmissionEnvMappings
  adapter: StorageAdmissionHelperPolicy | StorageAdmissionNativePolicy
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function parseOutputKind(key: string): StorageAdmissionOutputKind | null {
  return STORAGE_ADMISSION_OUTPUT_KINDS.find((kind) => kind === key) ?? null
}

function isCompleteRoots(
  roots: Partial<StorageAdmissionCanonicalRoots>
): roots is StorageAdmissionCanonicalRoots {
  return STORAGE_ADMISSION_OUTPUT_KINDS.every((kind) => typeof roots[kind] === 'string')
}

function parseEnvMappings(raw: unknown): StorageAdmissionEnvMappings | undefined | null {
  if (raw === undefined) {
    return undefined
  }
  if (!isPlainRecord(raw)) {
    return null
  }
  const out: StorageAdmissionEnvMappings = {}
  for (const [key, value] of Object.entries(raw)) {
    const kind = parseOutputKind(key)
    if (
      !kind ||
      !isStringArray(value) ||
      !value.every((item) => item.length > 0 && !item.includes('\0'))
    ) {
      return null
    }
    out[kind] = value
  }
  return out
}

function parseHelperAdapter(adapter: Record<string, unknown>): StorageAdmissionHelperPolicy | null {
  if (
    typeof adapter.executable !== 'string' ||
    !isAbsolute(adapter.executable) ||
    hasControlChars(adapter.executable)
  ) {
    return null
  }
  let args: string[] | undefined
  if (adapter.args !== undefined) {
    if (!isStringArray(adapter.args) || !adapter.args.every((arg) => !arg.includes('\0'))) {
      return null
    }
    args = adapter.args
  }
  let envAllowlist: string[] | undefined
  if (adapter.envAllowlist !== undefined) {
    if (
      !isStringArray(adapter.envAllowlist) ||
      !adapter.envAllowlist.every((key) => key.length > 0 && !key.includes('\0'))
    ) {
      return null
    }
    envAllowlist = adapter.envAllowlist
  }
  return {
    kind: 'helper',
    executable: adapter.executable,
    ...(args ? { args } : {}),
    ...(envAllowlist ? { envAllowlist } : {})
  }
}

function parseNativeAdapter(adapter: Record<string, unknown>): StorageAdmissionNativePolicy | null {
  if (!isPlainRecord(adapter.roots)) {
    return null
  }
  const partial: Partial<StorageAdmissionCanonicalRoots> = {}
  for (const key of STORAGE_ADMISSION_OUTPUT_KINDS) {
    const value = adapter.roots[key]
    if (!isValidCanonicalAbsolutePath(value)) {
      return null
    }
    partial[key] = value
  }
  if (!isCompleteRoots(partial)) {
    return null
  }
  if (
    adapter.requireSeparateMount !== undefined &&
    typeof adapter.requireSeparateMount !== 'boolean'
  ) {
    return null
  }
  if (
    adapter.expectedUid !== undefined &&
    (typeof adapter.expectedUid !== 'number' ||
      !Number.isInteger(adapter.expectedUid) ||
      adapter.expectedUid < 0)
  ) {
    return null
  }
  return {
    kind: 'native',
    roots: partial,
    ...(typeof adapter.requireSeparateMount === 'boolean'
      ? { requireSeparateMount: adapter.requireSeparateMount }
      : {}),
    ...(typeof adapter.expectedUid === 'number' ? { expectedUid: adapter.expectedUid } : {})
  }
}

function parseAdapter(raw: unknown): StorageAdmissionHostPolicy['adapter'] | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  if (raw.kind === 'helper') {
    return parseHelperAdapter(raw)
  }
  if (raw.kind === 'native') {
    return parseNativeAdapter(raw)
  }
  return null
}

export function parseStorageAdmissionPolicyJson(
  rawText: string
):
  | { status: 'disabled' }
  | { status: 'enabled'; policy: StorageAdmissionHostPolicy }
  | { status: 'invalid'; safeReason: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { status: 'invalid', safeReason: 'Storage admission policy JSON is malformed' }
  }
  if (!isPlainRecord(parsed)) {
    return { status: 'invalid', safeReason: 'Storage admission policy must be a JSON object' }
  }
  if (parsed.schemaVersion !== 1) {
    return { status: 'invalid', safeReason: 'Unsupported storage admission policy schemaVersion' }
  }
  if (parsed.enabled === false) {
    return { status: 'disabled' }
  }
  if (parsed.enabled !== true) {
    return {
      status: 'invalid',
      safeReason: 'Storage admission policy enabled flag must be boolean'
    }
  }
  const deadlineMs =
    parsed.deadlineMs === undefined ? DEFAULT_STORAGE_ADMISSION_DEADLINE_MS : parsed.deadlineMs
  if (
    typeof deadlineMs !== 'number' ||
    !Number.isFinite(deadlineMs) ||
    deadlineMs <= 0 ||
    deadlineMs > MAX_STORAGE_ADMISSION_DEADLINE_MS
  ) {
    return {
      status: 'invalid',
      safeReason: `Storage admission policy deadlineMs must be within 1-${MAX_STORAGE_ADMISSION_DEADLINE_MS}`
    }
  }
  const allowControlRecoveryBypass =
    parsed.allowControlRecoveryBypass === undefined ? true : parsed.allowControlRecoveryBypass
  if (typeof allowControlRecoveryBypass !== 'boolean') {
    return {
      status: 'invalid',
      safeReason: 'Storage admission policy allowControlRecoveryBypass must be boolean'
    }
  }
  const envMappings = parseEnvMappings(parsed.envMappings)
  if (envMappings === null) {
    return { status: 'invalid', safeReason: 'Storage admission policy envMappings is invalid' }
  }
  const adapter = parseAdapter(parsed.adapter)
  if (!adapter) {
    return { status: 'invalid', safeReason: 'Storage admission policy adapter is invalid' }
  }
  return {
    status: 'enabled',
    policy: {
      schemaVersion: 1,
      enabled: true,
      deadlineMs,
      allowControlRecoveryBypass,
      ...(envMappings ? { envMappings } : {}),
      adapter
    }
  }
}
