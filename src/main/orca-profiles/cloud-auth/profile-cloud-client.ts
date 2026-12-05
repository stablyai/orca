import { mainSessionFetch } from '../../network/main-session-fetch'
import { cleanCloudServiceOrigin } from '../../../shared/network/cloud-service-url'
import { collectAuthorizedDesktopReport } from './desktop-client-report'
import type {
  OrcaCloudCapabilities,
  OrcaCloudOrgSummary,
  OrcaProfileCloudSummary
} from '../../../shared/orca-profiles/orca-profiles'
import { normalizeCapabilities } from './profile-cloud-capabilities'
import { OrcaCloudRequestError } from './orca-cloud-request-error'
import {
  refreshKtIdentityCapabilities,
  refreshKtIdentitySession,
  revokeKtIdentitySession,
  selectKtIdentityOrganization
} from '../kt-identity/kt-identity-session'
import { createKtIdentityProfile } from '../kt-identity/kt-identity-sign-in'
import type { OrcaCloudAuthConfig } from './profile-cloud-auth-config'
import type { OrcaCloudAuthorizationCode } from './profile-cloud-pkce'
import type { OrcaCloudSession } from '../cloud-session/profile-cloud-session-store'
import type { OrcaCloudSessionExchangeResponse } from '../cloud-session/profile-cloud-session-exchange'
import { readWakeToken, wakeTokenRequest } from './profile-cloud-refresh-wake-token'
import { cancelUnreadResponseBody } from '../../lib/unread-response-body'

type ExchangeCodeArgs = OrcaCloudAuthorizationCode & {
  localProfileId: string
  /** Asks for a wake token beside the session (the invite wake). */
  machineId?: string | null
}

type CreateCloudProfileArgs = {
  orgId?: string
  name?: string
}

type SelectOrgResponse = {
  cloud: OrcaProfileCloudSummary
  organizations?: OrcaCloudOrgSummary[]
  capabilities: OrcaCloudCapabilities
}

type CapabilityRefreshResponse = {
  cloud?: OrcaProfileCloudSummary
  organizations?: OrcaCloudOrgSummary[]
  capabilities: OrcaCloudCapabilities
}

export { OrcaCloudRequestError } from './orca-cloud-request-error'

function assertString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`invalid_orca_cloud_${field}`)
  }
  const trimmed = value.trim()
  if (!trimmed) {
    throw new Error(`invalid_orca_cloud_${field}`)
  }
  return trimmed
}

function optionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed || undefined
}

function assertNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`invalid_orca_cloud_${field}`)
  }
  return value
}

function normalizeOrganizations(value: unknown): OrcaCloudOrgSummary[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const organizations: OrcaCloudOrgSummary[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const record = item as Record<string, unknown>
    if (typeof record.orgId !== 'string' || typeof record.name !== 'string') {
      continue
    }
    const orgId = record.orgId.trim()
    const name = record.name.trim()
    if (!orgId || !name) {
      continue
    }
    organizations.push({
      orgId,
      name,
      role: typeof record.role === 'string' && record.role.trim() ? record.role.trim() : undefined
    })
  }
  return organizations
}

function normalizeCloudSummary(value: unknown): OrcaProfileCloudSummary {
  if (!value || typeof value !== 'object') {
    throw new Error('invalid_orca_cloud_profile')
  }
  const record = value as Record<string, unknown>
  return {
    cloudProfileId: assertString(record.cloudProfileId, 'profile_id'),
    userId: assertString(record.userId, 'user_id'),
    email: assertString(record.email, 'email'),
    displayName: optionalString(record.displayName),
    activeOrgId: optionalString(record.activeOrgId),
    activeOrgName: optionalString(record.activeOrgName),
    linkedAt:
      typeof record.linkedAt === 'number' && Number.isFinite(record.linkedAt)
        ? record.linkedAt
        : Date.now()
  }
}

function normalizeSessionResponse(value: unknown): OrcaCloudSessionExchangeResponse {
  if (!value || typeof value !== 'object') {
    throw new Error('invalid_orca_cloud_session')
  }
  const record = value as Record<string, unknown>
  const wakeToken = readWakeToken(record.wakeToken)
  return {
    ...(wakeToken ? { wakeToken } : {}),
    accessToken: assertString(record.accessToken, 'access_token'),
    refreshToken: assertString(record.refreshToken, 'refresh_token'),
    expiresAt: assertNumber(record.expiresAt, 'expires_at'),
    cloud: normalizeCloudSummary(record.cloud),
    organizations: normalizeOrganizations(record.organizations),
    capabilities: normalizeCapabilities(record.capabilities)
  }
}

const CLOUD_REQUEST_TIMEOUT_MS = 30_000

// Two attempts plus the replay delay must settle inside the server's 60s rotation grace.
const CLOUD_REFRESH_TIMEOUT_MS = 20_000

type PostJsonOptions = {
  accessToken?: string
  timeoutMs?: number
  reportHeaders?: Record<string, string>
}

// Without an explicit rejection, a rotating credential may already be spent.
export function isAmbiguousCloudRequestFailure(error: unknown): boolean {
  return !(error instanceof OrcaCloudRequestError)
}

// Proxies, CDNs and gateways answer with HTML; only the auth server's JSON carries a verdict.
async function readCloudErrorCode(response: Response): Promise<string | undefined> {
  if (!response.headers.get('content-type')?.toLowerCase().includes('application/json')) {
    await cancelUnreadResponseBody(response)
    return undefined
  }
  try {
    const body: unknown = await response.json()
    return body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
      ? body.error
      : undefined
  } catch {
    return undefined
  }
}

async function postJson<T>(url: string, body: unknown, options?: PostJsonOptions): Promise<T> {
  const response = await mainSessionFetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(options?.accessToken ? { authorization: `Bearer ${options.accessToken}` } : {}),
      ...options?.reportHeaders
    },
    body: JSON.stringify(body),
    // Redirects could leak rotating credentials; timeout bounds renderer IPC waits.
    redirect: 'error',
    signal: AbortSignal.timeout(options?.timeoutMs ?? CLOUD_REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) {
    throw new OrcaCloudRequestError(response.status, await readCloudErrorCode(response))
  }
  return (await response.json()) as T
}

export async function exchangeOrcaCloudAuthCode(
  config: OrcaCloudAuthConfig,
  args: ExchangeCodeArgs
): Promise<OrcaCloudSessionExchangeResponse> {
  return normalizeSessionResponse(
    await postJson(config.sessionEndpoint, {
      code: args.code,
      codeVerifier: args.codeVerifier,
      nonce: args.nonce,
      redirectUri: args.redirectUri,
      state: args.state,
      localProfileId: args.localProfileId,
      ...wakeTokenRequest(args.machineId)
    })
  )
}

export async function refreshOrcaCloudCapabilities(
  config: OrcaCloudAuthConfig,
  session: OrcaCloudSession
): Promise<CapabilityRefreshResponse> {
  if (config.provider === 'kt-identity') {
    return refreshKtIdentityCapabilities(config, session)
  }
  const response = await postJson<{
    cloud?: unknown
    organizations?: unknown
    capabilities: unknown
  }>(config.capabilitiesEndpoint, {}, { accessToken: session.accessToken })
  return {
    cloud: response.cloud === undefined ? undefined : normalizeCloudSummary(response.cloud),
    organizations: normalizeOrganizations(response.organizations),
    capabilities: normalizeCapabilities(response.capabilities)
  }
}

export async function uploadDesktopReportAfterCapabilityRefresh(
  config: OrcaCloudAuthConfig,
  session: OrcaCloudSession,
  capabilities: OrcaCloudCapabilities
): Promise<void> {
  if (config.provider === 'kt-identity') {
    return
  }
  const reportHeaders = collectAuthorizedDesktopReport(capabilities, session.identity)
  if (reportHeaders) {
    await postJson(
      config.capabilitiesEndpoint,
      {},
      { accessToken: session.accessToken, reportHeaders }
    )
  }
}

/** `machineId` asks for a wake token beside the session (the invite wake). */
export async function refreshOrcaCloudSession(
  config: OrcaCloudAuthConfig,
  session: OrcaCloudSession,
  machineId?: string | null
): Promise<OrcaCloudSessionExchangeResponse> {
  if (config.provider === 'kt-identity') {
    return refreshKtIdentitySession(config, session)
  }
  return normalizeSessionResponse(
    await postJson(
      config.refreshEndpoint,
      { refreshToken: session.refreshToken, ...wakeTokenRequest(machineId) },
      { timeoutMs: CLOUD_REFRESH_TIMEOUT_MS }
    )
  )
}

export async function createOrcaCloudProfile(
  config: OrcaCloudAuthConfig,
  session: OrcaCloudSession,
  args: CreateCloudProfileArgs,
  openBrowser?: (url: string) => Promise<void>
): Promise<OrcaCloudSessionExchangeResponse> {
  if (config.provider === 'kt-identity') {
    return createKtIdentityProfile(config, session, args, openBrowser)
  }
  return normalizeSessionResponse(
    await postJson(
      config.profileEndpoint,
      // The refresh token proves the long-lived sign-in, not just a short-lived access token.
      { orgId: args.orgId, name: args.name, refreshToken: session.refreshToken },
      { accessToken: session.accessToken }
    )
  )
}

export async function selectOrcaCloudOrg(
  config: OrcaCloudAuthConfig,
  session: OrcaCloudSession,
  orgId: string
): Promise<SelectOrgResponse> {
  if (config.provider === 'kt-identity') {
    return selectKtIdentityOrganization(config, session, orgId)
  }
  const response = await postJson<{
    cloud: unknown
    organizations?: unknown
    capabilities: unknown
  }>(config.orgEndpoint, { orgId }, { accessToken: session.accessToken })
  return {
    cloud: normalizeCloudSummary(response.cloud),
    organizations: normalizeOrganizations(response.organizations),
    capabilities: normalizeCapabilities(response.capabilities)
  }
}

export async function revokeOrcaCloudSession(
  config: OrcaCloudAuthConfig,
  session: OrcaCloudSession
): Promise<void> {
  if (config.provider === 'kt-identity') {
    return revokeKtIdentitySession(config, session)
  }
  await postJson(
    config.logoutEndpoint,
    { refreshToken: session.refreshToken },
    { accessToken: session.accessToken }
  )
}
