import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import type { OrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { OrcaCloudRequestError } from '../orca-profiles/cloud-auth/profile-cloud-client'
import {
  SETTINGS_SYNC_PLATFORMS,
  SETTINGS_SYNC_SCHEMA_VERSION,
  type SettingsSyncPayload,
  type SettingsSyncPlatform,
  type SettingsSyncSnapshot
} from '../../shared/settings-sync/settings-sync-types'

export const SETTINGS_SYNC_PATH = '/v1/desktop/settings-sync'
export const SETTINGS_SYNC_REQUEST_TIMEOUT_MS = 20_000
export const MAX_CLIENT_UPLOAD_BYTES = 240 * 1024
export const MAX_RESPONSE_BODY_BYTES = 512 * 1024
export const MAX_ERROR_BODY_BYTES = 16 * 1024

const MAX_VALID_TIMESTAMP_MS = 8.64e15
const ERROR_CODE_RE = /^[a-z0-9_.-]{1,64}$/i
const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export class SettingsSyncRequestError extends OrcaCloudRequestError {
  constructor(
    statusCode: number,
    errorCode?: string,
    public readonly retryAfterSeconds?: number | null
  ) {
    super(statusCode, errorCode)
    this.name = 'SettingsSyncRequestError'
  }
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stripPrototypeKeysDeep(value: unknown, depth = 0): unknown {
  if (depth > 12) {
    throw new Error('invalid_settings_sync_snapshot')
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripPrototypeKeysDeep(item, depth + 1))
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    if (PROTOTYPE_KEYS.has(k)) {
      continue
    }
    Object.defineProperty(out, k, {
      value: stripPrototypeKeysDeep(v, depth + 1),
      enumerable: true,
      writable: true,
      configurable: true
    })
  }
  return out
}

function sanitizeDisplayLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const out: string[] = []
  for (const ch of raw) {
    const cp = ch.codePointAt(0)!
    const isControl =
      cp <= 0x1f ||
      (cp >= 0x7f && cp <= 0x9f) ||
      cp === 0x200e ||
      cp === 0x200f ||
      (cp >= 0x202a && cp <= 0x202e) ||
      (cp >= 0x2066 && cp <= 0x2069)
    if (!isControl) {
      out.push(ch)
    }
  }
  const trimmed = out.join('').trim()
  if (!trimmed) {
    return null
  }
  return Array.from(trimmed).slice(0, 80).join('')
}

export function settingsSyncUrl(
  config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>,
  query?: Record<string, string>
): string {
  const url = new URL(SETTINGS_SYNC_PATH, `${config.apiBaseUrl}/`)
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      url.searchParams.set(k, v)
    }
  }
  return url.toString()
}

function parsePlatform(raw: unknown): SettingsSyncPlatform | null {
  for (const platform of SETTINGS_SYNC_PLATFORMS) {
    if (raw === platform) {
      return platform
    }
  }
  return null
}

export async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const contentLength = response.headers.get('content-length')
  if (contentLength) {
    const declared = Number(contentLength)
    if (Number.isFinite(declared) && declared > maxBytes) {
      await cancelUnreadResponseBody(response)
      throw new Error('settings_sync_response_too_large')
    }
  }
  if (!response.body) {
    return null
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error('settings_sync_response_too_large')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (total === 0) {
    return null
  }
  const combined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(combined))
}

export function normalizeSnapshot(raw: unknown): SettingsSyncSnapshot | null {
  if (raw === null || raw === undefined) {
    return null
  }
  if (!isPlainRecord(raw)) {
    throw new Error('invalid_settings_sync_snapshot')
  }
  const schemaVersion = Number(raw.schemaVersion)
  if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1) {
    throw new Error('invalid_settings_sync_snapshot')
  }
  if (schemaVersion > SETTINGS_SYNC_SCHEMA_VERSION) {
    throw new SettingsSyncRequestError(400, 'upgrade_required')
  }
  const revision = Number(raw.revision)
  const updatedAt = Number(raw.updatedAt)
  if (
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    typeof raw.contentHash !== 'string' ||
    !Number.isSafeInteger(updatedAt) ||
    updatedAt < 0 ||
    updatedAt > MAX_VALID_TIMESTAMP_MS ||
    !isPlainRecord(raw.payload) ||
    !isPlainRecord(raw.payload.settings)
  ) {
    throw new Error('invalid_settings_sync_snapshot')
  }
  if (raw.payload.ui !== undefined && !isPlainRecord(raw.payload.ui)) {
    throw new Error('invalid_settings_sync_snapshot')
  }
  if (raw.payload.keybindings !== undefined && !isPlainRecord(raw.payload.keybindings)) {
    throw new Error('invalid_settings_sync_snapshot')
  }
  const updatedByRaw = isPlainRecord(raw.updatedBy) ? raw.updatedBy : {}
  const cleanedRaw = stripPrototypeKeysDeep(raw.payload)
  if (!isPlainRecord(cleanedRaw) || !isPlainRecord(cleanedRaw.settings)) {
    throw new Error('invalid_settings_sync_snapshot')
  }
  const cleanedPayload: SettingsSyncPayload = {
    settings: cleanedRaw.settings,
    ...(isPlainRecord(cleanedRaw.ui) ? { ui: cleanedRaw.ui } : {}),
    ...(isPlainRecord(cleanedRaw.keybindings) ? { keybindings: cleanedRaw.keybindings } : {})
  }
  return {
    schemaVersion,
    revision,
    contentHash: raw.contentHash.slice(0, 128),
    updatedAt,
    updatedBy: {
      machineLabel: sanitizeDisplayLabel(updatedByRaw.machineLabel),
      platform: parsePlatform(updatedByRaw.platform)
    },
    payload: cleanedPayload
  }
}

export async function readErrorBody(
  response: Response
): Promise<{ errorCode?: string; retryAfterSeconds?: number | null }> {
  const headerRetry = response.headers.get('retry-after')
  let retryAfterSeconds: number | null = null
  if (headerRetry) {
    const parsed = Number.parseInt(headerRetry, 10)
    if (Number.isFinite(parsed) && parsed > 0) {
      retryAfterSeconds = Math.min(parsed, 3_600)
    }
  }
  if (!response.headers.get('content-type')?.toLowerCase().includes('application/json')) {
    await cancelUnreadResponseBody(response)
    return { retryAfterSeconds }
  }
  try {
    const body = await readBoundedJson(response, MAX_ERROR_BODY_BYTES)
    if (!isPlainRecord(body)) {
      return { retryAfterSeconds }
    }
    const rawCode = typeof body.error === 'string' ? body.error.trim() : ''
    const errorCode = ERROR_CODE_RE.test(rawCode) ? rawCode : undefined
    if (
      retryAfterSeconds === null &&
      typeof body.retryAfterSeconds === 'number' &&
      Number.isFinite(body.retryAfterSeconds) &&
      body.retryAfterSeconds > 0
    ) {
      retryAfterSeconds = Math.min(Math.ceil(body.retryAfterSeconds), 3_600)
    }
    return { errorCode, retryAfterSeconds }
  } catch {
    return { retryAfterSeconds }
  }
}
