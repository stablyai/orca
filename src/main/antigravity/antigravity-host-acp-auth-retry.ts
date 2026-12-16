import { AcpAgentError } from '../acp/transport/acp-errors'
import type { AntigravityOAuthNetworkError } from './antigravity-oauth-network-error'

// agy 1.5.31+ can answer `initialize` ~250-300ms before async OS keyring auth finishes loading.
const AUTH_STARTUP_RETRY_DELAYS_MS: readonly number[] = [200, 350]
// ACP's "authentication required" error.
const ACP_AUTH_REQUIRED_CODE = -32000

type AuthRetryConnection = {
  exited?: boolean
  onExit?: (listener: () => void) => void
  listSessions(params: { cwd: string }): Promise<unknown>
}

function waitBeforeAuthRetry(connection: AuthRetryConnection, delayMs: number): Promise<void> {
  if (delayMs <= 0 || connection.exited) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, delayMs)
    connection.onExit?.(finish)
  })
}

/** Retries transient startup -32000 `session/list` refusals on the open probe connection while agy finishes loading OS keyring auth. */
export async function listAntigravityProbeSessionsWithStartupRetry(
  connection: AuthRetryConnection,
  folder: string,
  checkNetworkError: () => Promise<AntigravityOAuthNetworkError | null>
): Promise<void> {
  let attempt = 0
  for (;;) {
    try {
      await connection.listSessions({ cwd: folder })
      return
    } catch (error) {
      if (!(error instanceof AcpAgentError) || error.code !== ACP_AUTH_REQUIRED_CODE) {
        throw error
      }
      const network = await checkNetworkError()
      if (network) {
        throw network
      }
      const delayMs = AUTH_STARTUP_RETRY_DELAYS_MS[attempt]
      if (delayMs === undefined || connection.exited) {
        throw error
      }
      attempt += 1
      await waitBeforeAuthRetry(connection, delayMs)
      if (connection.exited) {
        throw error
      }
    }
  }
}
