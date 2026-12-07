import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'
import { OrcaCloudRequestError } from '../cloud-auth/orca-cloud-request-error'
import { mainSessionFetch } from '../../network/main-session-fetch'
import { cleanCloudServiceUrl } from '../../../shared/network/cloud-service-url'

const REQUEST_TIMEOUT_MS = 15_000

export type KtIdentityChallenge = {
  sessionId: string
  userCode: string
  opaqueCode: string
  verificationUrl: string
  expiresAt: number
  intervalSeconds: number
  status: string
}

export type KtIdentityDeviceTokens = {
  accessToken: string
  refreshToken: string
  expiresAt: number
  refreshExpiresAt?: number
  deviceSessionId: string
  subject: string
}

export type KtIdentityOrganization = {
  workspaceId: string
  workspaceKey: string
  workspaceName: string
}

export type KtIdentityAccount = {
  id: string
  accountNo: string
  displayName?: string
  email?: string
  organizations: KtIdentityOrganization[]
}

type KtIdentityRequestOptions = {
  method?: 'GET' | 'POST' | 'DELETE'
  body?: unknown
  accessToken?: string
  signal?: AbortSignal
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`invalid_kt_identity_${field}`)
  }
  return value.trim()
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function timestamp(value: unknown, field: string): number {
  const parsed = typeof value === 'number' ? value : Date.parse(String(value))
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`invalid_kt_identity_${field}`)
  }
  return parsed
}

async function requestKtIdentity(
  url: string,
  options: KtIdentityRequestOptions = {}
): Promise<unknown> {
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    : AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const response = await mainSessionFetch(url, {
    method: options.method ?? 'GET',
    headers: {
      accept: 'application/json',
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.accessToken ? { authorization: `Bearer ${options.accessToken}` } : {})
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    redirect: 'error',
    signal
  })
  const body = await response.json().catch(() => null)
  if (!response.ok) {
    const error = optionalString(record(body).code)
    throw new OrcaCloudRequestError(response.status, error)
  }
  return body
}

function parseChallenge(value: unknown): KtIdentityChallenge {
  const body = record(value)
  const verificationUrl = cleanCloudServiceUrl(
    requiredString(body.login_deeplink || body.login_url, 'verification_url'),
    true
  )
  if (!verificationUrl) {
    throw new Error('invalid_kt_identity_verification_url')
  }
  const intervalSeconds = typeof body.interval === 'number' && body.interval > 0 ? body.interval : 5
  return {
    sessionId: requiredString(body.session_id, 'session_id'),
    userCode: requiredString(body.user_code, 'user_code'),
    opaqueCode: requiredString(body.opaque_code, 'opaque_code'),
    verificationUrl,
    expiresAt: timestamp(body.expires_at, 'expires_at'),
    intervalSeconds,
    status: requiredString(body.status, 'status')
  }
}

export async function createKtIdentityChallenge(
  config: OrcaCloudAuthConfig,
  input: {
    clientId: string
    clientType: 'orca_desktop' | 'orca_server'
    deviceName: string
    requestedAccountHint?: string
    signal?: AbortSignal
  }
): Promise<KtIdentityChallenge> {
  const response = await requestKtIdentity(config.sessionEndpoint, {
    method: 'POST',
    body: {
      client_id: input.clientId,
      client_type: input.clientType,
      device_name: input.deviceName,
      method: 'telegram',
      ...(input.requestedAccountHint ? { requested_account_hint: input.requestedAccountHint } : {})
    },
    signal: input.signal
  })
  return parseChallenge(response)
}

export async function getKtIdentityChallenge(
  config: OrcaCloudAuthConfig,
  sessionId: string,
  signal?: AbortSignal
): Promise<Pick<KtIdentityChallenge, 'status' | 'expiresAt' | 'userCode'>> {
  const response = await requestKtIdentity(
    `${config.sessionEndpoint}/${encodeURIComponent(sessionId)}`,
    { signal }
  )
  const body = record(response)
  return {
    status: requiredString(body.status, 'status'),
    expiresAt: timestamp(body.expires_at, 'expires_at'),
    userCode: requiredString(body.user_code, 'user_code')
  }
}

export async function exchangeKtIdentityChallenge(
  config: OrcaCloudAuthConfig,
  challenge: KtIdentityChallenge,
  input: { clientId: string; deviceName: string; signal?: AbortSignal }
): Promise<KtIdentityDeviceTokens> {
  return parseDeviceTokens(
    await requestKtIdentity(
      `${config.sessionEndpoint}/${encodeURIComponent(challenge.sessionId)}/token`,
      {
        method: 'POST',
        body: {
          opaque_code: challenge.opaqueCode,
          client_id: input.clientId,
          device_name: input.deviceName
        },
        signal: input.signal
      }
    )
  )
}

function parseDeviceTokens(value: unknown): KtIdentityDeviceTokens {
  const body = record(value)
  return {
    accessToken: requiredString(body.access_token, 'access_token'),
    refreshToken: requiredString(body.refresh_token, 'refresh_token'),
    expiresAt: timestamp(body.expires_at, 'expires_at'),
    ...(body.refresh_expires_at
      ? { refreshExpiresAt: timestamp(body.refresh_expires_at, 'refresh_expires_at') }
      : {}),
    deviceSessionId: requiredString(body.device_session_id, 'device_session_id'),
    subject: requiredString(body.subject, 'subject')
  }
}

export async function refreshKtIdentityTokens(
  config: OrcaCloudAuthConfig,
  refreshToken: string,
  signal?: AbortSignal
): Promise<KtIdentityDeviceTokens> {
  return parseDeviceTokens(
    await requestKtIdentity(config.refreshEndpoint, {
      method: 'POST',
      body: { refresh_token: refreshToken },
      signal
    })
  )
}

export async function readKtIdentityAccount(
  config: OrcaCloudAuthConfig,
  accessToken: string,
  signal?: AbortSignal
): Promise<KtIdentityAccount> {
  const response = record(await requestKtIdentity(config.profileEndpoint, { accessToken, signal }))
  const account = record(response.account)
  const profile = record(response.profile)
  const organizations = new Map<string, KtIdentityOrganization>()
  if (Array.isArray(response.organizations)) {
    for (const candidate of response.organizations) {
      const item = record(candidate)
      const status = optionalString(item.status)
      const membershipStatus = optionalString(item.membershipStatus)
      if ((status && status !== 'active') || (membershipStatus && membershipStatus !== 'active')) {
        continue
      }
      const workspaceId = requiredString(item.workspaceId, 'workspace_id')
      if (!organizations.has(workspaceId)) {
        organizations.set(workspaceId, {
          workspaceId,
          workspaceKey: optionalString(item.workspaceKey) ?? workspaceId,
          workspaceName: optionalString(item.workspaceName) ?? workspaceId
        })
      }
    }
  }
  return {
    id: requiredString(account.id, 'account_id'),
    accountNo: requiredString(account.accountNo, 'account_no'),
    displayName: optionalString(profile.displayName) ?? optionalString(account.displayName),
    email: optionalString(profile.email),
    organizations: [...organizations.values()]
  }
}

export async function readKtIdentityCapabilities(
  config: OrcaCloudAuthConfig,
  accessToken: string,
  signal?: AbortSignal
): Promise<unknown> {
  return requestKtIdentity(config.capabilitiesEndpoint, { accessToken, signal })
}

export async function revokeKtIdentityDeviceSession(
  config: OrcaCloudAuthConfig,
  accessToken: string,
  deviceSessionId: string,
  signal?: AbortSignal
): Promise<void> {
  await requestKtIdentity(`${config.logoutEndpoint}/${encodeURIComponent(deviceSessionId)}`, {
    method: 'DELETE',
    accessToken,
    signal
  })
}
