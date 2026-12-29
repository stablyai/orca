import { mainSessionFetch } from '../../network/main-session-fetch'
import type {
  AccountDeletionBlockerReason,
  AccountDeletionPreview
} from '#shared/orca-profiles/account-deletion'
import { normalizeAccountDeletionPreview } from '#shared/orca-profiles/account-deletion-preview'
import { cancelUnreadResponseBody } from '../../lib/unread-response-body'
import type { OrcaCloudAuthConfig } from './profile-cloud-auth-config'
import type { OrcaCloudSession } from '../cloud-session/profile-cloud-session-store'
import { OrcaCloudRequestError } from './profile-cloud-client'
import { isPlainRecord } from '#shared/validation/plain-record'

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

function accountDeletionUrl(config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>): string {
  return new URL(ACCOUNT_DELETION_PATH, `${config.apiBaseUrl}/`).toString()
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
      body.blockerReason === 'team' || body.blockerReason === 'catch_all'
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
  fetchImpl: typeof fetch = mainSessionFetch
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
  fetchImpl: typeof fetch = mainSessionFetch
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
