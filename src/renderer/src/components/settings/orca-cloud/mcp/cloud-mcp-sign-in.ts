// Orca Cloud's own sign-in to an MCP server, relayed through this desktop: a loopback listener here catches
// the browser's redirect and hands its query to Orca Cloud, which trades the code itself. No token ever
// reaches this computer. The listener is upstream's (remote-oauth-loopback.ts), as for a remote host.
import { openOwnedRemoteLoopback } from '@/runtime/mcp-servers/remote-oauth-loopback'
import type { OrcaCloudEnvironmentError } from '../../../../../../shared/hosted-sandbox/hosted-environment-api'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

export type CloudMcpSignInWords = { done: string; failed: string }

/**
 * Resolves when the attempt ends: null once Orca Cloud holds the sign-in, else why not. The browser tab
 * shows the outcome too.
 */
export async function signInCloudMcpServer(
  serverId: string,
  words: CloudMcpSignInWords
): Promise<OrcaCloudEnvironmentError | null> {
  const api = window.api?.orcaCloudMcp
  const loopback = await openOwnedRemoteLoopback()
  if (!api || !loopback) {
    return { code: 'unavailable', message: '' }
  }
  const redirectUri = `http://127.0.0.1:${loopback.port}/callback`
  const started = await api.signIn(serverId, redirectUri).catch(() => null)
  if (!started?.ok) {
    loopback.cancel()
    return started?.ok === false ? started.error : { code: 'unavailable', message: '' }
  }
  const { flowId, authorizeUrl, expiresAt } = started.data
  return new Promise((resolve) => {
    let settled = false
    const settle = (error: OrcaCloudEnvironmentError | null): void => {
      if (!settled) {
        settled = true
        resolve(error)
      }
    }
    void loopback
      .armForAttempt(
        { authorizationUrl: authorizeUrl, redirectUri, expiresAt },
        async (received) => {
          const finished = await api
            .finishSignIn(serverId, flowId, received.query)
            .catch(() => null)
          const error = finished?.ok
            ? null
            : finished?.ok === false
              ? finished.error
              : { code: 'unavailable', message: '' }
          settle(error)
          return error
            ? { ok: false, line: error.message || words.failed }
            : { ok: true, line: words.done }
        },
        () => settle({ code: 'cancelled', message: '' })
      )
      .then((armed) => {
        if (!armed) {
          settle({ code: 'unavailable', message: '' })
          return
        }
        // The provider's sign-in page belongs in the system browser, where the person's accounts are.
        openAppHttpLink(authorizeUrl, { destination: 'system' })
      })
  })
}
