import type {
  AccountDeletionBlockerReason,
  AccountDeletionDeletesSummary,
  AccountDeletionPreview,
  AccountDeletionTeamBlocker
} from '../../../shared/orca-profiles/account-deletion'
import { cancelUnreadResponseBody } from '../../lib/unread-response-body'
import type { OrcaCloudAuthConfig } from './profile-cloud-auth-config'
import type { OrcaCloudSession } from '../cloud-session/profile-cloud-session-store'
import { OrcaCloudRequestError } from './profile-cloud-client'

export const ACCOUNT_DELETION_PATH = '/v1/desktop/account/deletion'
const ACCOUNT_DELETION_PREVIEW_TIMEOUT_MS = 30_000
// Freeze takes 10-20s sync on the server; allow 60s before treating the start request as failed.
export const ACCOUNT_DELETION_START_TIMEOUT_MS = 60_000

export type AccountDeletionStartResponse = {
  status: 'deleting' | 'started_with_problem'
}

export class AccountDeletionRequestError extends OrcaCloudRequestError {
  constructor(
    statusCode: number,
    errorCode?: string,
    public readonly blockerReason?: AccountDeletionBlockerReason | null
  ) {
    super(statusCode, errorCode)
    this.name = 'AccountDeletionRequestError'
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function accountDeletionUrl(config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>): string {
  return new URL(ACCOUNT_DELETION_PATH, `${config.apiBaseUrl}/`).toString()
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`invalid_account_deletion_${field}`)
  }
  const trimmed = value.trim()
  if (!trimmed) {
    throw new Error(`invalid_account_deletion_${field}`)
  }
  return trimmed
}

function normalizeCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0
  }
  return Math.floor(value)
}

function normalizeBlockerReason(
  value: unknown,
  blocked: boolean
): AccountDeletionBlockerReason | null {
  if (value === 'team_membership' || value === 'manual_review') {
    return value
  }
  if (value === null || value === undefined) {
    return blocked ? 'manual_review' : null
  }
  return 'manual_review'
}

function normalizeTeamBlocker(value: unknown): AccountDeletionTeamBlocker | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const orgId = typeof value.orgId === 'string' ? value.orgId.trim() : ''
  const name = typeof value.name === 'string' ? value.name.trim() : ''
  if (!orgId || !name) {
    return null
  }
  return {
    orgId,
    name,
    role: value.role === 'owner' ? 'owner' : 'member'
  }
}

function normalizeDeletesSummary(value: unknown): AccountDeletionDeletesSummary {
  const record = isPlainRecord(value) ? value : {}
  return {
    sharedArtifacts: normalizeCount(record.sharedArtifacts),
    personalSkillsAndBots: normalizeCount(record.personalSkillsAndBots),
    botCloudConnections: record.botCloudConnections === true,
    relayPairings: record.relayPairings === true,
    cloudLoginsAndSettings: record.cloudLoginsAndSettings === true
  }
}

export function normalizeAccountDeletionPreview(value: unknown): AccountDeletionPreview {
  if (!isPlainRecord(value)) {
    throw new Error('invalid_account_deletion_preview')
  }
  const email = assertNonEmptyString(value.email, 'email')
  if (typeof value.blocked !== 'boolean') {
    throw new Error('invalid_account_deletion_blocked')
  }
  const teams = Array.isArray(value.teams)
    ? value.teams
        .map(normalizeTeamBlocker)
        .filter((team): team is AccountDeletionTeamBlocker => team !== null)
    : []
  // Any returned team blocks self-serve deletion even if the server omitted blocked=true.
  const blocked = value.blocked || teams.length > 0
  const blockerReason =
    teams.length > 0 ? 'team_membership' : normalizeBlockerReason(value.blockerReason, blocked)
  return {
    email,
    blocked,
    blockerReason,
    teams,
    deletes: normalizeDeletesSummary(value.deletes)
  }
}

async function readAccountDeletionError(
  response: Response
): Promise<{ errorCode?: string; blockerReason?: AccountDeletionBlockerReason | null }> {
  if (!response.headers.get('content-type')?.toLowerCase().includes('application/json')) {
    await cancelUnreadResponseBody(response)
    return {}
  }
  try {
    const body: unknown = await response.json()
    if (!isPlainRecord(body)) {
      return {}
    }
    const errorCode =
      typeof body.error === 'string' && body.error.trim() ? body.error.trim() : undefined
    const blockerReason =
      body.blockerReason === 'team_membership' || body.blockerReason === 'manual_review'
        ? body.blockerReason
        : body.blockerReason === null
          ? null
          : undefined
    return { errorCode, blockerReason }
  } catch {
    return {}
  }
}

export async function fetchOrcaAccountDeletionPreview(
  config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>,
  session: Pick<OrcaCloudSession, 'accessToken'>,
  fetchImpl: typeof fetch = fetch
): Promise<AccountDeletionPreview> {
  const response = await fetchImpl(accountDeletionUrl(config), {
    method: 'GET',
    headers: {
      authorization: `Bearer ${session.accessToken}`
    },
    redirect: 'error',
    signal: AbortSignal.timeout(ACCOUNT_DELETION_PREVIEW_TIMEOUT_MS)
  })
  if (!response.ok) {
    const details = await readAccountDeletionError(response)
    throw new AccountDeletionRequestError(response.status, details.errorCode, details.blockerReason)
  }
  const body: unknown = await response.json()
  return normalizeAccountDeletionPreview(body)
}

export async function startOrcaAccountDeletion(
  config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>,
  session: Pick<OrcaCloudSession, 'accessToken' | 'refreshToken'>,
  email: string,
  fetchImpl: typeof fetch = fetch
): Promise<AccountDeletionStartResponse> {
  const response = await fetchImpl(accountDeletionUrl(config), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${session.accessToken}`
    },
    // Refresh token stays in the main process to prove this sign-in without exposing it to renderer.
    body: JSON.stringify({
      email: email.trim(),
      refreshToken: session.refreshToken
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(ACCOUNT_DELETION_START_TIMEOUT_MS)
  })
  if (!response.ok) {
    const details = await readAccountDeletionError(response)
    throw new AccountDeletionRequestError(response.status, details.errorCode, details.blockerReason)
  }
  const body: unknown = await response.json()
  if (!isPlainRecord(body)) {
    throw new Error('invalid_account_deletion_start_response')
  }
  if (body.status === 'deleting' || body.status === 'started_with_problem') {
    return { status: body.status }
  }
  throw new Error('invalid_account_deletion_start_status')
}
