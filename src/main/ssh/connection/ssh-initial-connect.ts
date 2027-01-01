import type { SshConnectionStatus } from '#shared/remote-runtime/ssh/ssh-types'
import type { SshConnectAttempts } from './ssh-connect-attempts'
import { describeSshConnectFailure } from './ssh-connect-failure-next-step'
import { INITIAL_RETRY_ATTEMPTS, INITIAL_RETRY_DELAY_MS } from './ssh-connection-timing'
import { isCancelledConnectAttemptError } from './reconnect/ssh-connect-attempt-cancellation'
import {
  isTransientError,
  isAuthError,
  isPassphraseError
} from './reconnect/ssh-reconnect-error-classification'
import { sleep } from '#shared/timers/sleep'

type SshInitialConnectHost = {
  attempts: Pick<SshConnectAttempts, 'isDisposed' | 'claim' | 'isCurrent' | 'assertCurrent'>
  dial: (connectGeneration: number) => Promise<void>
  isLastQuestionDeclined: () => boolean
  onConnected: () => void
  setState: (status: SshConnectionStatus, error?: string) => void
}

/** The first connect, retried a few times on transient failures before it gives up. */
export async function connectSshWithRetries({
  attempts,
  dial,
  isLastQuestionDeclined,
  onConnected,
  setState
}: SshInitialConnectHost): Promise<void> {
  if (attempts.isDisposed) {
    throw new Error('Connection disposed')
  }

  let lastError: Error | null = null

  for (let attempt = 0; attempt < INITIAL_RETRY_ATTEMPTS; attempt++) {
    const connectGeneration = attempts.claim()
    try {
      await dial(connectGeneration)
      onConnected()
      return
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err))

      // Late cancellation errors must not overwrite Disconnect's published state.
      if (attempts.isDisposed) {
        throw lastError
      }

      // The replacement owns state; stale retries would fight it.
      if (!attempts.isCurrent(connectGeneration) || isCancelledConnectAttemptError(lastError)) {
        throw lastError
      }

      if (isAuthError(lastError) || isPassphraseError(lastError)) {
        setState('auth-failed', describeSshConnectFailure(lastError))
        throw lastError
      }

      // After Cancel the user is not kept waiting for retries that may not ask again.
      if (!isTransientError(lastError) || isLastQuestionDeclined()) {
        setState('error', describeSshConnectFailure(lastError))
        throw lastError
      }

      if (attempt < INITIAL_RETRY_ATTEMPTS - 1) {
        await sleep(INITIAL_RETRY_DELAY_MS)
        attempts.assertCurrent(connectGeneration)
      }
    }
  }

  const finalError = lastError ?? new Error('Connection failed')
  setState('error', describeSshConnectFailure(finalError))
  throw finalError
}
