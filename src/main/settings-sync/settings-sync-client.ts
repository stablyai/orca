import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { mainSessionFetch } from '../network/main-session-fetch'
import type { OrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import type { OrcaCloudSession } from '../orca-profiles/cloud-session/profile-cloud-session-store'
import {
  SETTINGS_SYNC_SCHEMA_VERSION,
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
  readBoundedJson,
  readErrorBody,
  SETTINGS_SYNC_PATH,
  SETTINGS_SYNC_REQUEST_TIMEOUT_MS,
  SettingsSyncRequestError,
  settingsSyncUrl
} from './settings-sync-client-http'

export { SETTINGS_SYNC_PATH, SettingsSyncRequestError }

export type FetchSyncedSettingsResult =
  | { readonly status: 'not-modified'; readonly etag: string | null }
  | {
      readonly status: 'ok'
      readonly exists: boolean
      readonly revision: number
      readonly snapshot: SettingsSyncSnapshot | null
      readonly etag: string | null
    }

export type UploadSyncedSettingsResult =
  | {
      readonly status: 'ok'
      readonly revision: number
      readonly unchanged: boolean
      readonly snapshot: SettingsSyncSnapshot
      readonly etag: string | null
    }
  | {
      readonly status: 'conflict'
      readonly revision: number
      readonly snapshot: SettingsSyncSnapshot | null
      readonly etag: string | null
    }

export type DeleteSyncedSettingsRemoteResult =
  | { readonly status: 'ok'; readonly deleted: boolean }
  | {
      readonly status: 'conflict'
      readonly revision: number
      readonly snapshot: SettingsSyncSnapshot | null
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
  const revision = Number(body.revision ?? 0)
  const snapshot = body.exists ? normalizeSnapshot(body.snapshot) : null
  return {
    status: 'ok',
    exists: body.exists && snapshot !== null,
    revision: Number.isSafeInteger(revision) && revision >= 0 ? revision : 0,
    snapshot,
    etag
  }
}

export async function uploadSyncedSettings(
  config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>,
  session: Pick<OrcaCloudSession, 'accessToken'>,
  input: {
    expectedRevision: number
    machineLabel: string | null
    platform: SettingsSyncPlatform
    payload: SettingsSyncPayload
  },
  options: { fetchImpl?: typeof fetch } = {}
): Promise<UploadSyncedSettingsResult> {
  const serialized = JSON.stringify({
    schemaVersion: SETTINGS_SYNC_SCHEMA_VERSION,
    expectedRevision: input.expectedRevision,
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
    if (isPlainRecord(body) && body.error === 'revision_conflict') {
      const revision = Number(body.revision ?? 0)
      return {
        status: 'conflict',
        revision: Number.isSafeInteger(revision) && revision >= 0 ? revision : 0,
        snapshot: normalizeSnapshot(body.snapshot),
        etag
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
    revision: snapshot.revision,
    unchanged: body.unchanged === true,
    snapshot,
    etag
  }
}

export async function deleteSyncedSettingsRemote(
  config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>,
  session: Pick<OrcaCloudSession, 'accessToken'>,
  options: { expectedRevision?: number; fetchImpl?: typeof fetch } = {}
): Promise<DeleteSyncedSettingsRemoteResult> {
  const fetchFn = options.fetchImpl ?? mainSessionFetch
  const url = settingsSyncUrl(
    config,
    options.expectedRevision !== undefined
      ? { expectedRevision: String(options.expectedRevision) }
      : undefined
  )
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
    const body = await readBoundedJson(response, MAX_RESPONSE_BODY_BYTES).catch(() => null)
    if (isPlainRecord(body) && body.error === 'revision_conflict') {
      const revision = Number(body.revision ?? 0)
      return {
        status: 'conflict',
        revision: Number.isSafeInteger(revision) && revision >= 0 ? revision : 0,
        snapshot: normalizeSnapshot(body.snapshot)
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
    deleted: isPlainRecord(body) && body.deleted === true
  }
}
