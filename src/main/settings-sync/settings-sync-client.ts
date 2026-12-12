import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { mainSessionFetch } from '../network/main-session-fetch'
import type { OrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import type { OrcaCloudSession } from '../orca-profiles/cloud-session/profile-cloud-session-store'
import {
  SETTINGS_SYNC_SCHEMA_VERSION,
  type SettingsSyncCloudState,
  type SettingsSyncPayload,
  type SettingsSyncPlatform,
  type SettingsSyncSnapshot
} from '../../shared/settings-sync/settings-sync-types'
import {
  isPlainRecord,
  MAX_CLIENT_UPLOAD_BYTES,
  MAX_ERROR_BODY_BYTES,
  MAX_RESPONSE_BODY_BYTES,
  normalizeSnapshot,
  parseCloudState,
  readBoundedJson,
  readErrorBody,
  SETTINGS_SYNC_PATH,
  SETTINGS_SYNC_REQUEST_TIMEOUT_MS,
  SettingsSyncRequestError,
  settingsSyncUrl
} from './settings-sync-client-http'
export {
  fetchSyncedSettingsHistory,
  fetchSyncedSettingsRevision
} from './settings-sync-client-history'

export { SETTINGS_SYNC_PATH, SettingsSyncRequestError }

export type FetchSyncedSettingsResult =
  | { readonly status: 'not-modified'; readonly etag: string | null }
  | {
      readonly status: 'ok'
      readonly exists: boolean
      readonly state: SettingsSyncCloudState
      readonly syncGeneration: number
      readonly revision: number
      readonly clearedAt: number | null
      readonly snapshot: SettingsSyncSnapshot | null
      readonly etag: string | null
    }

export type UploadSyncedSettingsResult =
  | {
      readonly status: 'ok'
      readonly syncGeneration: number
      readonly revision: number
      readonly unchanged: boolean
      readonly snapshot: SettingsSyncSnapshot
      readonly etag: string | null
    }
  | {
      readonly status: 'conflict' | 'cleared' | 'corrupt'
      readonly state: SettingsSyncCloudState
      readonly syncGeneration: number
      readonly revision: number
      readonly clearedAt: number | null
      readonly snapshot: SettingsSyncSnapshot | null
      readonly etag: string | null
    }

export type DeleteSyncedSettingsRemoteResult =
  | {
      readonly status: 'ok'
      readonly deleted: boolean
      readonly state: SettingsSyncCloudState
      readonly syncGeneration: number
      readonly revision: number
      readonly clearedAt: number | null
    }
  | {
      readonly status: 'conflict'
      readonly state: SettingsSyncCloudState
      readonly syncGeneration: number
      readonly revision: number
    }

function parseNonNegInt(raw: unknown, fallback = 0): number {
  const num = Number(raw ?? fallback)
  return Number.isSafeInteger(num) && num >= 0 ? num : fallback
}

function parseNullableInt(raw: unknown): number | null {
  if (raw === null || raw === undefined) {
    return null
  }
  const num = Number(raw)
  return Number.isSafeInteger(num) && num >= 0 ? num : null
}

export async function fetchSyncedSettings(
  config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>,
  session: Pick<OrcaCloudSession, 'accessToken'>,
  options: { etag?: string | null; fetchImpl?: typeof fetch } = {}
): Promise<FetchSyncedSettingsResult> {
  const fetchFn = options.fetchImpl ?? mainSessionFetch
  const headers: Record<string, string> = {
    authorization: `Bearer ${session.accessToken}`,
    accept: 'application/json'
  }
  if (options.etag) {
    headers['if-none-match'] = options.etag
  }
  const response = await fetchFn(settingsSyncUrl(config), {
    method: 'GET',
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(SETTINGS_SYNC_REQUEST_TIMEOUT_MS)
  })
  const etag = response.headers.get('etag')
  if (response.status === 304) {
    await cancelUnreadResponseBody(response)
    return { status: 'not-modified', etag }
  }
  if (!response.ok) {
    const { errorCode, retryAfterSeconds } = await readErrorBody(response)
    throw new SettingsSyncRequestError(response.status, errorCode, retryAfterSeconds)
  }
  const body = await readBoundedJson(response, MAX_RESPONSE_BODY_BYTES)
  if (!isPlainRecord(body) || typeof body.exists !== 'boolean') {
    throw new Error('invalid_settings_sync_response')
  }
  const state = parseCloudState(body.state, body.exists)
  const snapshot = state === 'active' && body.exists ? normalizeSnapshot(body.snapshot) : null
  if (state === 'active' && snapshot === null) {
    throw new Error('invalid_settings_sync_response')
  }
  const syncGeneration = parseNonNegInt(body.syncGeneration, snapshot?.syncGeneration ?? 0)
  const revision = parseNonNegInt(body.revision, snapshot?.revision ?? 0)
  return {
    status: 'ok',
    exists: state === 'active' && snapshot !== null,
    state,
    syncGeneration,
    revision,
    clearedAt: parseNullableInt(body.clearedAt),
    snapshot,
    etag
  }
}

export async function uploadSyncedSettings(
  config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>,
  session: Pick<OrcaCloudSession, 'accessToken'>,
  input: {
    expectedRevision: number
    expectedSyncGeneration?: number
    reinitialize?: boolean
    clientId?: string | null
    machineLabel: string | null
    platform: SettingsSyncPlatform
    payload: SettingsSyncPayload
  },
  options: { fetchImpl?: typeof fetch } = {}
): Promise<UploadSyncedSettingsResult> {
  const serialized = JSON.stringify({
    schemaVersion: SETTINGS_SYNC_SCHEMA_VERSION,
    expectedRevision: input.expectedRevision,
    ...(input.expectedSyncGeneration !== undefined
      ? { expectedSyncGeneration: input.expectedSyncGeneration }
      : {}),
    ...(input.reinitialize ? { reinitialize: true } : {}),
    ...(input.clientId ? { clientId: input.clientId } : {}),
    machineLabel: input.machineLabel,
    platform: input.platform,
    payload: input.payload
  })
  if (Buffer.byteLength(serialized, 'utf8') > MAX_CLIENT_UPLOAD_BYTES) {
    throw new SettingsSyncRequestError(413, 'payload_too_large')
  }
  const fetchFn = options.fetchImpl ?? mainSessionFetch
  const response = await fetchFn(settingsSyncUrl(config), {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      'content-type': 'application/json',
      accept: 'application/json'
    },
    body: serialized,
    redirect: 'error',
    signal: AbortSignal.timeout(SETTINGS_SYNC_REQUEST_TIMEOUT_MS)
  })
  const etag = response.headers.get('etag')
  if (response.status === 409) {
    const body = await readBoundedJson(response, MAX_RESPONSE_BODY_BYTES).catch(() => null)
    if (isPlainRecord(body)) {
      const err = body.error
      if (err === 'revision_conflict' || err === 'cloud_cleared' || err === 'cloud_corrupt') {
        const snapshot = err === 'revision_conflict' ? normalizeSnapshot(body.snapshot) : null
        const state = parseCloudState(body.state, err === 'revision_conflict' && snapshot !== null)
        return {
          status:
            err === 'cloud_cleared' ? 'cleared' : err === 'cloud_corrupt' ? 'corrupt' : 'conflict',
          state,
          syncGeneration: parseNonNegInt(body.syncGeneration, snapshot?.syncGeneration ?? 0),
          revision: parseNonNegInt(body.revision, snapshot?.revision ?? 0),
          clearedAt: parseNullableInt(body.clearedAt),
          snapshot,
          etag
        }
      }
    }
    throw new SettingsSyncRequestError(409, 'revision_conflict')
  }
  if (!response.ok) {
    const { errorCode, retryAfterSeconds } = await readErrorBody(response)
    throw new SettingsSyncRequestError(response.status, errorCode, retryAfterSeconds)
  }
  const body = await readBoundedJson(response, MAX_RESPONSE_BODY_BYTES)
  if (!isPlainRecord(body)) {
    throw new Error('invalid_settings_sync_response')
  }
  const snapshot = normalizeSnapshot(body.snapshot)
  if (!snapshot) {
    throw new Error('invalid_settings_sync_snapshot')
  }
  return {
    status: 'ok',
    syncGeneration: snapshot.syncGeneration,
    revision: snapshot.revision,
    unchanged: body.unchanged === true,
    snapshot,
    etag
  }
}

export async function deleteSyncedSettingsRemote(
  config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>,
  session: Pick<OrcaCloudSession, 'accessToken'>,
  options: {
    expectedRevision?: number
    expectedSyncGeneration?: number
    fetchImpl?: typeof fetch
  } = {}
): Promise<DeleteSyncedSettingsRemoteResult> {
  const fetchFn = options.fetchImpl ?? mainSessionFetch
  const query: Record<string, string> = {}
  if (options.expectedRevision !== undefined) {
    query.expectedRevision = String(options.expectedRevision)
  }
  if (options.expectedSyncGeneration !== undefined) {
    query.expectedSyncGeneration = String(options.expectedSyncGeneration)
  }
  const url = settingsSyncUrl(config, '', Object.keys(query).length > 0 ? query : undefined)
  const response = await fetchFn(url, {
    method: 'DELETE',
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      accept: 'application/json'
    },
    redirect: 'error',
    signal: AbortSignal.timeout(SETTINGS_SYNC_REQUEST_TIMEOUT_MS)
  })
  if (response.status === 409) {
    const body = await readBoundedJson(response, MAX_ERROR_BODY_BYTES).catch(() => null)
    if (isPlainRecord(body) && body.error === 'revision_conflict') {
      return {
        status: 'conflict',
        state: parseCloudState(body.state, false),
        syncGeneration: parseNonNegInt(body.syncGeneration),
        revision: parseNonNegInt(body.revision)
      }
    }
    throw new SettingsSyncRequestError(409, 'revision_conflict')
  }
  if (!response.ok) {
    const { errorCode, retryAfterSeconds } = await readErrorBody(response)
    throw new SettingsSyncRequestError(response.status, errorCode, retryAfterSeconds)
  }
  const body = await readBoundedJson(response, MAX_ERROR_BODY_BYTES)
  return {
    status: 'ok',
    deleted: isPlainRecord(body) && body.deleted === true,
    state: isPlainRecord(body) ? parseCloudState(body.state, false) : 'cleared',
    syncGeneration: isPlainRecord(body) ? parseNonNegInt(body.syncGeneration) : 0,
    revision: isPlainRecord(body) ? parseNonNegInt(body.revision) : 0,
    clearedAt: isPlainRecord(body) ? parseNullableInt(body.clearedAt) : null
  }
}
