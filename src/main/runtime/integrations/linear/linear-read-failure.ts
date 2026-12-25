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
  return toLinearAccessError(error)
}

export async function readLinearWriteLookup<T>(lookup: () => Promise<T>): Promise<T> {
  try {
    return await lookup()
  } catch (error) {
    throw mapLinearReadFailure(error)
  }
}
