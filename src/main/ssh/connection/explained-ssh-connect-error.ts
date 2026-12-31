import { isSshCredentialDeclinedError } from '../authentication/ssh-credential-decline'
import { describeSshConnectFailure } from './ssh-connect-failure-next-step'
import { isSshSessionStartFailure } from './ssh-session-start-failure'

/** The same SSH failure led by what to do about it; its code and raw text stay for whoever reads them. */
export function explainedSshConnectError(error: unknown): unknown {
  if (
    !(error instanceof Error) ||
    !isSshSessionStartFailure(error) ||
    isSshCredentialDeclinedError(error)
  ) {
    return error
  }
  const message = describeSshConnectFailure(error)
  if (message === error.message) {
    return error
  }
  const explained = new Error(message, { cause: error })
  return 'code' in error ? Object.assign(explained, { code: error.code }) : explained
}
