import type {
  AccountDeletionPreviewResult,
  AccountDeletionStartResult
} from '../../../shared/orca-profiles/account-deletion'
import { ensureActiveOrcaProfile, type ActiveOrcaProfileState } from '../profile-index-store'
import {
  runWithFreshOrcaCloudSession,
  type CloudSessionOperationResult
} from '../cloud-session/profile-cloud-session-refresh'
import {
  getOrcaCloudAuthConfig,
  isOrcaCloudDevAuthEnabled,
  type OrcaCloudAuthConfig
} from './profile-cloud-auth-config'
import { OrcaCloudRequestError } from './profile-cloud-client'
import type { OrcaCloudSession } from '../cloud-session/profile-cloud-session-store'
import {
  AccountDeletionRequestError,
  fetchOrcaAccountDeletionPreview,
  startOrcaAccountDeletion
} from './account-deletion-client'

function shouldRetryAfterAccessTokenRefresh(error: unknown): boolean {
  return (
    error instanceof OrcaCloudRequestError &&
    error.statusCode === 401 &&
    error.errorCode !== 'invalid_grant'
  )
}

type AccountDeletionSessionCallResult<T> =
  | { status: 'unconfigured' }
  | { status: 'reconnect-required' }
  | { status: 'ok'; value: T }
  | { status: 'request-error'; error: OrcaCloudRequestError }

async function runAccountDeletionSessionCall<T>(
  userDataPath: string,
  call: (
    config: OrcaCloudAuthConfig,
    session: OrcaCloudSession,
    active: ActiveOrcaProfileState
  ) => Promise<T>
): Promise<AccountDeletionSessionCallResult<T>> {
  const active = ensureActiveOrcaProfile(userDataPath)
  if (isOrcaCloudDevAuthEnabled()) {
    return { status: 'unconfigured' }
  }
  const configState = getOrcaCloudAuthConfig()
  if (!configState.configured) {
    return { status: 'unconfigured' }
  }
  const operation: CloudSessionOperationResult<
    { ok: true; value: T } | { ok: false; error: OrcaCloudRequestError }
  > = await runWithFreshOrcaCloudSession(
    configState.config,
    active,
    userDataPath,
    async (session) => {
      try {
        return { ok: true as const, value: await call(configState.config, session, active) }
      } catch (error) {
        if (error instanceof OrcaCloudRequestError && !shouldRetryAfterAccessTokenRefresh(error)) {
          return { ok: false as const, error }
        }
        throw error
      }
    }
  )
  if (operation.status !== 'ok') {
    return { status: 'reconnect-required' }
  }
  return operation.value.ok
    ? { status: 'ok', value: operation.value.value }
    : { status: 'request-error', error: operation.value.error }
}

export async function previewCurrentOrcaAccountDeletion(
  userDataPath: string,
  fetchImpl: typeof fetch = fetch
): Promise<AccountDeletionPreviewResult> {
  try {
    const result = await runAccountDeletionSessionCall(userDataPath, (config, session) =>
      fetchOrcaAccountDeletionPreview(config, session, fetchImpl)
    )
    if (result.status === 'unconfigured' || result.status === 'reconnect-required') {
      return { status: result.status }
    }
    if (result.status === 'ok') {
      return { status: 'ok', preview: result.value }
    }
    if (result.error.statusCode === 429) {
      return { status: 'rate-limited' }
    }
    return { status: 'failed', error: result.error.errorCode ?? result.error.message }
  } catch (error) {
    return { status: 'failed', error: error instanceof Error ? error.message : String(error) }
  }
}

function mapStartRequestError(error: OrcaCloudRequestError): AccountDeletionStartResult {
  if (error.statusCode === 409 && error.errorCode === 'blocked') {
    const blockerReason =
      error instanceof AccountDeletionRequestError ? error.blockerReason : undefined
    return { status: 'blocked', ...(blockerReason !== undefined ? { blockerReason } : {}) }
  }
  if (error.statusCode === 429) {
    return { status: 'failed', error: 'rate_limited', errorCode: 'rate_limited' }
  }
  const errorCode = error.errorCode
  return {
    status: 'failed',
    error: errorCode ?? error.message,
    ...(errorCode ? { errorCode } : {})
  }
}

export async function startCurrentOrcaAccountDeletion(
  userDataPath: string,
  email: string,
  expectedUserId?: string,
  fetchImpl: typeof fetch = fetch
): Promise<AccountDeletionStartResult> {
  const trimmedEmail = email.trim()
  if (!trimmedEmail) {
    return { status: 'failed', error: 'email_mismatch', errorCode: 'email_mismatch' }
  }
  let startSent = false
  let accountChanged = false
  try {
    const result = await runAccountDeletionSessionCall(userDataPath, (config, session, active) => {
      // If another window switched accounts while the native confirmation was open, refuse to send.
      if (
        expectedUserId &&
        (active.profile.cloud?.userId !== expectedUserId ||
          (session.identity !== undefined && session.identity.userId !== expectedUserId))
      ) {
        accountChanged = true
        return Promise.resolve({ status: 'deleting' as const })
      }
      startSent = true
      return startOrcaAccountDeletion(config, session, trimmedEmail, fetchImpl)
    })
    if (accountChanged) {
      return { status: 'failed', error: 'reconnect_required', errorCode: 'reconnect_required' }
    }
    if (result.status === 'unconfigured') {
      return { status: 'failed', error: 'unconfigured', errorCode: 'unconfigured' }
    }
    if (result.status === 'reconnect-required') {
      return { status: 'failed', error: 'reconnect_required', errorCode: 'reconnect_required' }
    }
    if (result.status === 'ok') {
      return { status: result.value.status }
    }
    return mapStartRequestError(result.error)
  } catch (error) {
    if (error instanceof OrcaCloudRequestError) {
      return mapStartRequestError(error)
    }
    // Without an HTTP verdict after sending POST, the server may already have frozen the account.
    return {
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
      ...(startSent ? { errorCode: 'unknown_outcome' } : {})
    }
  }
}
