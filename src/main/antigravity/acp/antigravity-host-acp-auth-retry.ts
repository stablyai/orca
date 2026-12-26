import { ACP_AUTH_REQUIRED_CODE } from '../../acp/launch/acp-auth-error-classifier'
import {
  AcpAgentError,
  AcpConnectionClosedError,
  AcpSignInPromptError
} from '../../acp/transport/acp-errors'
import type { AntigravityOAuthNetworkError } from '../login/antigravity-oauth-network-error'

// agy 1.5.31+ can answer `initialize` ~250-300ms before async OS keyring auth finishes.
// 800ms total wait covers ~3x the observed window while staying well within PROBE_TIMEOUT_MS.
const AUTH_STARTUP_RETRY_DELAYS_MS: readonly number[] = [150, 250, 400]

type AuthRetryConnection = {
  exited?: boolean
  closed?: boolean
  onExit?: (listener: () => void) => void
  listSessions(params: { cwd: string }): Promise<unknown>
}

function connectionEnded(connection: AuthRetryConnection): boolean {
  return Boolean(connection.exited || connection.closed)
}

function waitBeforeAuthRetry(delayMs: number, signal: AbortSignal): Promise<void> {
  if (delayMs <= 0 || signal.aborted) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, delayMs)
    timer.unref?.()
    signal.addEventListener('abort', finish, { once: true })
  })
}

/** Retries transient startup -32000 `session/list` refusals on the open probe connection while agy
 *  finishes loading OS keyring auth. */
export async function listAntigravityProbeSessionsWithStartupRetry(
  connection: AuthRetryConnection,
  folder: string,
  checkNetworkError: () => Promise<AntigravityOAuthNetworkError | null>,
  signal?: AbortSignal
): Promise<void> {
  const stop = new AbortController()
  const onParentAbort = (): void => stop.abort()
  if (signal?.aborted || connectionEnded(connection)) {
    stop.abort()
  } else {
    signal?.addEventListener('abort', onParentAbort, { once: true })
    connection.onExit?.(() => stop.abort())
  }

  let attempt = 0
  try {
    for (;;) {
      if (signal?.aborted || connectionEnded(connection)) {
        throw new AcpConnectionClosedError('Antigravity ACP probe closed before confirming sign-in')
      }
      try {
        await connection.listSessions({ cwd: folder })
        return
      } catch (error) {
        if (
          !(error instanceof AcpAgentError) ||
          error.code !== ACP_AUTH_REQUIRED_CODE ||
          error instanceof AcpSignInPromptError
        ) {
          throw error
        }
        if (signal?.aborted) {
          throw new AcpConnectionClosedError(
            'Antigravity ACP probe aborted before confirming sign-in'
          )
        }
        const network = await checkNetworkError()
        if (network) {
          throw network
        }
        const delayMs = AUTH_STARTUP_RETRY_DELAYS_MS[attempt]
        if (delayMs === undefined) {
          if (signal?.aborted) {
            throw new AcpConnectionClosedError(
              'Antigravity ACP probe aborted before confirming sign-in'
            )
          }
          throw error
        }
        attempt += 1
        await waitBeforeAuthRetry(delayMs, stop.signal)
      }
    }
  } finally {
    signal?.removeEventListener('abort', onParentAbort)
  }
}
