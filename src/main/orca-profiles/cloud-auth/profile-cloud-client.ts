import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { CloudSessionServerReply } from '../cloud-session/profile-cloud-session-owner'
import { cloudSessionFetch } from '../../network/main-session-fetch'
import { cleanCloudServiceOrigin } from '../../../shared/network/cloud-service-url'
import { parseRetryAfterHeaderMs } from '../../../shared/network/retry-after-header'
import { collectAuthorizedDesktopReport } from './desktop-client-report'
import type {
  OrcaCloudCapabilities,
  OrcaCloudOrgSummary,
  OrcaProfileCloudSummary
} from '../../../shared/orca-profiles/orca-profiles'
import { ORCA_CLOUD_TEAM_SETTINGS } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import { ORCA_CLOUD_TEAM_SHARING_FLAG } from '#shared/orca-profiles/orca-cloud-capabilities'
import { orcaCloudTeamPolicySchema } from '../../../shared/orca-profiles/orca-cloud-team-policy-schema'
import type { OrcaCloudAuthConfig } from './profile-cloud-auth-config'
import type { OrcaCloudAuthorizationCode } from './profile-cloud-pkce'
import type { OrcaCloudSession } from '../cloud-session/profile-cloud-session-store'
import type { OrcaCloudSessionExchangeResponse } from '../cloud-session/profile-cloud-session-exchange'
import { readWakeToken, wakeTokenRequest } from './profile-cloud-refresh-wake-token'
import { OrcaCloudRequestError } from './profile-cloud-request-error'
import { thisComputerKey } from '../../phone-account-access/this-computer-key'
import { cancelUnreadResponseBody } from '../../lib/unread-response-body'
import { isPlainRecord } from '#shared/validation/plain-record'

export {
  OrcaCloudRequestError,
  isAmbiguousCloudRequestFailure
} from './profile-cloud-request-error'

type ExchangeCodeArgs = OrcaCloudAuthorizationCode & {
  localProfileId: string
  /** Asks for a wake token beside the session (the invite wake). */
  machineId?: string | null
}

type CreateCloudProfileArgs = {
  orgId?: string
  name?: string
}

type SelectOrgResponse = CloudSessionServerReply & { cloud: OrcaProfileCloudSummary }

function assertString(value: unknown, field: string): string {
  const trimmed = optionalString(value)
  if (!trimmed) {
    throw new Error(`invalid_orca_cloud_${field}`)
  }
  return trimmed
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function assertNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`invalid_orca_cloud_${field}`)
  }
  return value
}

function normalizeCapabilities(
  value: unknown,
  previous?: OrcaCloudCapabilities,
  saved = previous
): OrcaCloudCapabilities {
  if (previous && value === undefined) {
    return previous
  }
  const record = isPlainRecord(value) ? value : {}
  const rawFlags = record.flags
  const flags: Record<string, boolean> = {}
  let invalidEnterpriseSso = false
  let validFlags = false
  if (isPlainRecord(rawFlags)) {
    validFlags = true
    for (const [key, flag] of Object.entries(rawFlags)) {
      if (typeof flag === 'boolean') {
        flags[key] = flag
      } else if (key === 'enterprise.sso') {
        invalidEnterpriseSso = true
      } else if (key === ORCA_CLOUD_TEAM_SETTINGS) {
        validFlags = false
      }
    }
  }
  // Only an answer that lists rights may take sharing away.
  if (!isPlainRecord(rawFlags) && saved?.flags[ORCA_CLOUD_TEAM_SHARING_FLAG] === true) {
    flags[ORCA_CLOUD_TEAM_SHARING_FLAG] = true
  }
  const consoleOrigin =
    typeof record.consoleOrigin === 'string'
      ? cleanCloudServiceOrigin(record.consoleOrigin, false)
      : null
  const teamPolicy =
    flags[ORCA_CLOUD_TEAM_SETTINGS] === true
      ? orcaCloudTeamPolicySchema.safeParse(record.teamPolicy)
      : undefined
  const receivedAt = Date.now()
  const timestamp = record.refreshedAt
  const trusted = typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp > 0
  return {
    flags,
    ...(invalidEnterpriseSso ? { invalidEnterpriseSso: true } : {}),
    receivedAt:
      trusted && previous?.refreshedAtSource === 'server' && previous.refreshedAt === timestamp
        ? previous.receivedAt
        : receivedAt,
    refreshedAt: trusted ? timestamp : receivedAt,
    refreshedAtSource:
      trusted && validFlags && teamPolicy?.success !== false ? 'server' : 'fallback',
    ...(consoleOrigin ? { consoleOrigin } : {}),
    ...(teamPolicy?.success ? { teamPolicy: teamPolicy.data } : {})
  }
}

function normalizeOrganizations(value: unknown): OrcaCloudOrgSummary[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const organizations: OrcaCloudOrgSummary[] = []
  for (const record of value) {
    if (
      !isPlainRecord(record) ||
      typeof record.orgId !== 'string' ||
      typeof record.name !== 'string'
    ) {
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

const TakeOver = lazyZodSchema(() =>
  z.object({
    ownerId: z.string().min(1),
    owner: z.string().trim().min(1),
    orgId: z.string().min(1),
    botIds: z.array(z.string())
  })
)

function normalizeSessionResponse(
  value: unknown,
  previous?: OrcaCloudCapabilities
): OrcaCloudSessionExchangeResponse {
  if (!value || typeof value !== 'object') {
    throw new Error('invalid_orca_cloud_session')
  }
  const record = value as Record<string, unknown>
  const wakeToken = readWakeToken(record.wakeToken)
  const takeOver = TakeOver.safeParse(record.takeOver).data
  return {
    ...(takeOver ? { takeOver } : {}),
    ...(wakeToken ? { wakeToken } : {}),
    accessToken: assertString(record.accessToken, 'access_token'),
    refreshToken: assertString(record.refreshToken, 'refresh_token'),
    expiresAt: assertNumber(record.expiresAt, 'expires_at'),
    cloud: normalizeCloudSummary(record.cloud),
    organizations: normalizeOrganizations(record.organizations),
    capabilities: normalizeCapabilities(record.capabilities, previous)
  }
}

const CLOUD_REQUEST_TIMEOUT_MS = 30_000
const CLOUD_RETRY_AFTER_MAX_MS = 5 * 60_000

// Two attempts plus the replay delay must settle inside the server's 60s rotation grace.
const CLOUD_REFRESH_TIMEOUT_MS = 20_000

type PostJsonOptions = {
  accessToken?: string
  timeoutMs?: number
  reportHeaders?: Record<string, string>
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
  const response = await cloudSessionFetch(url, {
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
    const retryAfterMs = parseRetryAfterHeaderMs(
      response.headers.get('retry-after'),
      CLOUD_RETRY_AFTER_MAX_MS
    )
    throw new OrcaCloudRequestError(
      response.status,
      await readCloudErrorCode(response),
      retryAfterMs
    )
  }
  return (await response.json()) as T
}

/** Each request for a session tells this computer's key, so the account's phones can check it. */
async function requestSession(
  url: string,
  body: object,
  options?: PostJsonOptions,
  previous?: OrcaCloudCapabilities
): Promise<OrcaCloudSessionExchangeResponse> {
  const computerKey = thisComputerKey()
  const response = await postJson(url, { ...body, computerKey }, options)
  return { ...normalizeSessionResponse(response, previous), computerKey }
}

export async function exchangeOrcaCloudAuthCode(
  config: OrcaCloudAuthConfig,
  args: ExchangeCodeArgs
): Promise<OrcaCloudSessionExchangeResponse> {
  return await requestSession(config.sessionEndpoint, {
    code: args.code,
    codeVerifier: args.codeVerifier,
    nonce: args.nonce,
    redirectUri: args.redirectUri,
    state: args.state,
    localProfileId: args.localProfileId,
    ...wakeTokenRequest(args.machineId)
  })
}

export async function refreshOrcaCloudCapabilities(
  config: OrcaCloudAuthConfig,
  session: OrcaCloudSession
): Promise<CloudSessionServerReply> {
  const response = await postJson<{
    cloud?: unknown
    organizations?: unknown
    capabilities: unknown
  }>(config.capabilitiesEndpoint, {}, { accessToken: session.accessToken })
  return {
    cloud: response.cloud === undefined ? undefined : normalizeCloudSummary(response.cloud),
    organizations: normalizeOrganizations(response.organizations),
    capabilities: normalizeCapabilities(response.capabilities, undefined, session.capabilities)
  }
}

export async function uploadDesktopReportAfterCapabilityRefresh(
  config: OrcaCloudAuthConfig,
  session: OrcaCloudSession,
  capabilities: OrcaCloudCapabilities
): Promise<void> {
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
  return await requestSession(
    config.refreshEndpoint,
    { refreshToken: session.refreshToken, ...wakeTokenRequest(machineId) },
    { timeoutMs: CLOUD_REFRESH_TIMEOUT_MS },
    session.capabilities
  )
}

export async function createOrcaCloudProfile(
  config: OrcaCloudAuthConfig,
  session: OrcaCloudSession,
  args: CreateCloudProfileArgs
): Promise<OrcaCloudSessionExchangeResponse> {
  return await requestSession(
    config.profileEndpoint,
    // The refresh token proves the long-lived sign-in, not just a short-lived access token.
    { orgId: args.orgId, name: args.name, refreshToken: session.refreshToken },
    { accessToken: session.accessToken }
  )
}

export async function selectOrcaCloudOrg(
  config: OrcaCloudAuthConfig,
  session: OrcaCloudSession,
  orgId: string
): Promise<SelectOrgResponse> {
  const response = await postJson<{
    cloud: unknown
    organizations?: unknown
    capabilities: unknown
  }>(config.orgEndpoint, { orgId }, { accessToken: session.accessToken })
  return {
    cloud: normalizeCloudSummary(response.cloud),
    organizations: normalizeOrganizations(response.organizations),
    capabilities: normalizeCapabilities(response.capabilities, undefined, session.capabilities)
  }
}

export async function revokeOrcaCloudSession(
  config: OrcaCloudAuthConfig,
  session: OrcaCloudSession
): Promise<void> {
  await postJson(
    config.logoutEndpoint,
    { refreshToken: session.refreshToken },
    { accessToken: session.accessToken }
  )
}
