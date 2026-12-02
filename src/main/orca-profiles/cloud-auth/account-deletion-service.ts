import type {
  AccountDeletionPreviewResult,
  AccountDeletionStartResult
} from '../../../shared/orca-profiles/account-deletion'
import { ensureActiveOrcaProfile } from '../profile-index-store'
import { runWithFreshOrcaCloudSession } from '../cloud-session/profile-cloud-session-refresh'
import { getOrcaCloudAuthConfig, isOrcaCloudDevAuthEnabled } from './profile-cloud-auth-config'
import { OrcaCloudRequestError } from './profile-cloud-client'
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

export async function previewCurrentOrcaAccountDeletion(
  userDataPath: string,
  fetchImpl: typeof fetch = fetch
): Promise<AccountDeletionPreviewResult> {
  const active = ensureActiveOrcaProfile(userDataPath)
  if (isOrcaCloudDevAuthEnabled()) {
    return { status: 'unconfigured' }
  }
  const configState = getOrcaCloudAuthConfig()
  if (!configState.configured) {
    return { status: 'unconfigured' }
  }
  try {
    const operation = await runWithFreshOrcaCloudSession(
      configState.config,
      active,
      userDataPath,
      async (session) => {
        try {
          return {
            ok: true as const,
            preview: await fetchOrcaAccountDeletionPreview(configState.config, session, fetchImpl)
          }
        } catch (error) {
          if (
            error instanceof OrcaCloudRequestError &&
            !shouldRetryAfterAccessTokenRefresh(error)
          ) {
            return { ok: false as const, error }
          }
          throw error
        }
      }
    )
    if (operation.status !== 'ok') {
      return { status: 'reconnect-required' }
    }
    if (operation.value.ok) {
      return { status: 'ok', preview: operation.value.preview }
    }
    const requestError = operation.value.error
    if (requestError.statusCode === 429) {
      return { status: 'rate-limited' }
    }
    return { status: 'failed', error: requestError.errorCode ?? requestError.message }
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
  fetchImpl: typeof fetch = fetch
): Promise<AccountDeletionStartResult> {
  const trimmedEmail = email.trim()
  if (!trimmedEmail) {
    return { status: 'failed', error: 'email_mismatch', errorCode: 'email_mismatch' }
  }
  const active = ensureActiveOrcaProfile(userDataPath)
  if (isOrcaCloudDevAuthEnabled()) {
    return { status: 'failed', error: 'unconfigured', errorCode: 'unconfigured' }
  }
  const configState = getOrcaCloudAuthConfig()
  if (!configState.configured) {
    return { status: 'failed', error: 'unconfigured', errorCode: 'unconfigured' }
  }
  try {
    const operation = await runWithFreshOrcaCloudSession(
      configState.config,
      active,
      userDataPath,
      async (session) => {
        try {
          return {
            ok: true as const,
            response: await startOrcaAccountDeletion(
              configState.config,
              session,
              trimmedEmail,
              fetchImpl
            )
          }
        } catch (error) {
          if (
            error instanceof OrcaCloudRequestError &&
            !shouldRetryAfterAccessTokenRefresh(error)
          ) {
            return { ok: false as const, error }
          }
          throw error
        }
      }
    )
    if (operation.status !== 'ok') {
      return { status: 'failed', error: 'reconnect_required', errorCode: 'reconnect_required' }
    }
    if (operation.value.ok) {
      return { status: operation.value.response.status }
    }
    return mapStartRequestError(operation.value.error)
  } catch (error) {
    return { status: 'failed', error: error instanceof Error ? error.message : String(error) }
  }
}
