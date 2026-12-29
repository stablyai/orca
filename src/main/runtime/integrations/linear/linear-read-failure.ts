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
  if (isLinearAuthError(error)) {
    return linearError('linear_auth_expired', 'Linear authentication expired.', {
      nextSteps: ['Reconnect Linear from Orca settings.']
    })
  }
  // listIssues/getIssue/searchIssues rethrow expired auth as a plain Error(LINEAR_AUTHENTICATION_ERROR).
  if (errorMessage(error) === LINEAR_AUTHENTICATION_ERROR) {
    return linearError('linear_auth_expired', LINEAR_AUTHENTICATION_ERROR)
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
