import { mainSessionFetch } from '../network/main-session-fetch'
import type { OrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import type { OrcaCloudSession } from '../orca-profiles/cloud-session/profile-cloud-session-store'
import type {
  SettingsSyncHistoryEntry,
  SettingsSyncSnapshot
} from '../../shared/settings-sync/settings-sync-types'
import {
  isPlainRecord,
  MAX_RESPONSE_BODY_BYTES,
  normalizeHistoryEntry,
  normalizeSnapshot,
  readBoundedJson,
  readErrorBody,
  SETTINGS_SYNC_REQUEST_TIMEOUT_MS,
  SettingsSyncRequestError,
  settingsSyncUrl
} from './settings-sync-client-http'

export async function fetchSyncedSettingsHistory(
  config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>,
  session: Pick<OrcaCloudSession, 'accessToken'>,
  options: { fetchImpl?: typeof fetch } = {}
): Promise<SettingsSyncHistoryEntry[]> {
  const fetchFn = options.fetchImpl ?? mainSessionFetch
  const response = await fetchFn(settingsSyncUrl(config, '/history'), {
    method: 'GET',
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      accept: 'application/json'
    },
    redirect: 'error',
    signal: AbortSignal.timeout(SETTINGS_SYNC_REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) {
    const { errorCode, retryAfterSeconds } = await readErrorBody(response)
    throw new SettingsSyncRequestError(response.status, errorCode, retryAfterSeconds)
  }
  const body = await readBoundedJson(response, MAX_RESPONSE_BODY_BYTES)
  if (!isPlainRecord(body) || !Array.isArray(body.entries)) {
    return []
  }
  return body.entries
    .map((entry) => normalizeHistoryEntry(entry))
    .filter((entry): entry is SettingsSyncHistoryEntry => entry !== null)
}

export async function fetchSyncedSettingsRevision(
  config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>,
  session: Pick<OrcaCloudSession, 'accessToken'>,
  revision: number,
  options: { fetchImpl?: typeof fetch } = {}
): Promise<SettingsSyncSnapshot> {
  const fetchFn = options.fetchImpl ?? mainSessionFetch
  const response = await fetchFn(settingsSyncUrl(config, `/revisions/${revision}`), {
    method: 'GET',
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      accept: 'application/json'
    },
    redirect: 'error',
    signal: AbortSignal.timeout(SETTINGS_SYNC_REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) {
    const { errorCode, retryAfterSeconds } = await readErrorBody(response)
    throw new SettingsSyncRequestError(response.status, errorCode, retryAfterSeconds)
  }
  const body = await readBoundedJson(response, MAX_RESPONSE_BODY_BYTES)
  const snapshot = isPlainRecord(body) ? normalizeSnapshot(body.snapshot) : null
  if (!snapshot) {
    throw new Error('invalid_settings_sync_snapshot')
  }
  return snapshot
}
