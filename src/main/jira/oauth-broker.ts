import type { JiraOAuthConfig } from './oauth-environment'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { serveLoopbackCallback } from '../orca-profiles/cloud-auth/loopback-callback'
import type { HostOAuthRefreshed } from '../host-oauth/host-oauth-refresh'

export const JIRA_OAUTH_TOKEN_URL = 'https://auth.atlassian.com/oauth/token'
const SCOPES = [
  'read:jira-work',
  'write:jira-work',
  'read:jira-user',
  'offline_access',
  'read:board-scope:jira-software',
  'read:board-scope.admin:jira-software',
  'read:project:jira'
].join(' ')

export type JiraOAuthBroker = {
  exchange(input: {
    code: string
    verifier: string
    redirectUri: string
    signal?: AbortSignal
  }): Promise<HostOAuthRefreshed>
  refresh(refreshToken: string, signal?: AbortSignal): Promise<Response>
}

export function createDirectJiraOAuthBroker(
  config: JiraOAuthConfig,
  request: typeof fetch = fetch
): JiraOAuthBroker {
  function token(fields: Record<string, string>, signal?: AbortSignal): Promise<Response> {
    return request(JIRA_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      redirect: 'error',
      signal: signal ?? AbortSignal.timeout(15_000),
      body: JSON.stringify({
        ...fields,
        client_id: config.clientId,
        ...(config.clientSecret ? { client_secret: config.clientSecret } : {})
      })
    })
  }

  return {
    async exchange({ code, verifier, redirectUri, signal }) {
      const response = await token(
        {
          grant_type: 'authorization_code',
          code,
          code_verifier: verifier,
          redirect_uri: redirectUri
        },
        signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : undefined
      )
      const body = await response.json().catch(() => null)
      if (
        !response.ok ||
        typeof body?.access_token !== 'string' ||
        !body.access_token ||
        typeof body.refresh_token !== 'string' ||
        !body.refresh_token ||
        typeof body.expires_in !== 'number' ||
        !Number.isFinite(body.expires_in) ||
        body.expires_in <= 0
      ) {
        throw new Error('Atlassian did not issue a Jira OAuth grant. Check the app configuration.')
      }
      return {
        accessToken: body.access_token,
        refreshToken: body.refresh_token,
        expiresAt: Date.now() + Math.min(body.expires_in, config.maxTokenSeconds) * 1000,
        scope: typeof body.scope === 'string' ? body.scope : undefined
      }
    },
    refresh: (refreshToken, signal) =>
      token({ grant_type: 'refresh_token', refresh_token: refreshToken }, signal)
  }
}

export function matchesJiraOAuthState(expected: string, received: string | null): boolean {
  const left = Buffer.from(expected)
  const right = Buffer.from(received ?? '')
  return left.length === right.length && timingSafeEqual(left, right)
}

export async function authorizeJiraOAuth(
  config: JiraOAuthConfig,
  broker: JiraOAuthBroker,
  open: (url: string) => Promise<void> | void,
  signal?: AbortSignal
): Promise<HostOAuthRefreshed> {
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(32).toString('base64url')
  const redirectUri = `http://localhost:${config.port}/callback`
  const authorize = new URL('https://auth.atlassian.com/authorize')
  authorize.search = new URLSearchParams({
    audience: 'api.atlassian.com',
    client_id: config.clientId,
    scope: SCOPES,
    redirect_uri: redirectUri,
    state,
    response_type: 'code',
    prompt: 'consent',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256'
  }).toString()
  const code = await serveLoopbackCallback<string>({
    path: '/callback',
    host: 'localhost',
    port: config.port,
    timeoutMs: 5 * 60_000,
    signal,
    errors: {
      timeout: 'Jira sign-in timed out.',
      cancelled: 'Jira sign-in was cancelled.',
      unavailable: 'The Jira OAuth callback port is unavailable.',
      failed: 'Jira sign-in failed.'
    },
    successPage: '<p>Return to Orca to finish connecting Jira.</p>',
    onListening: () => open(authorize.href),
    read: (url) => {
      const params = url.searchParams
      if (
        params.getAll('state').length !== 1 ||
        !matchesJiraOAuthState(state, params.get('state'))
      ) {
        return { kind: 'stray', message: 'Invalid Jira sign-in state.' }
      }
      const returnedCode = params.get('code')
      if (!params.has('error') && params.getAll('code').length === 1 && returnedCode) {
        return { kind: 'accept', value: returnedCode }
      }
      const message = 'Atlassian sign-in was declined or could not complete.'
      return { kind: 'reject', error: new Error(message), message }
    }
  })
  signal?.throwIfAborted()
  return broker.exchange({ code, verifier, redirectUri, signal })
}
