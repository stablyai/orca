import { errorMessage } from '#shared/errors/error-message'
import { LINEAR_AUTHENTICATION_ERROR } from '#shared/secure-storage/integration-credential-errors'
import {
  linearError,
  LinearAgentAccessError,
  toLinearAccessError
} from '../../../linear/issues/context/linear-access-errors'
import { isAuthError as isLinearAuthError } from '../../../linear/accounts/linear-account-client'

export function mapLinearReadFailure(error: unknown): LinearAgentAccessError {
  if (error instanceof LinearAgentAccessError) {
    return error
  }
  // Issue reads can rethrow an expired sign-in as a plain workspace error.
  const sdkAuthError = isLinearAuthError(error)
  if (sdkAuthError || errorMessage(error) === LINEAR_AUTHENTICATION_ERROR) {
    const message = sdkAuthError ? 'Linear authentication expired.' : LINEAR_AUTHENTICATION_ERROR
    return linearError('linear_auth_expired', message, {
      nextSteps: ['Reconnect Linear from Orca settings.']
    })
  }
  return toLinearAccessError(error)
}

export async function readLinearWriteLookup<T>(lookup: () => Promise<T>): Promise<T> {
  try {
    return await lookup()
  } catch (error) {
    throw mapLinearReadFailure(error)
  }
}
