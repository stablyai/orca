// What Orca registers as a client for a bot's app, and how it retries a scoped registration a
// server refused.
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationMixed,
  OAuthClientMetadata
} from '@modelcontextprotocol/sdk/shared/auth.js'
import { botClientName } from '../bot-home'
import type { BotToolAuthServer } from './bot-tool-oauth-discovery'
import { BotToolSignInError } from './bot-tool-oauth'
import type { OAuthFetch } from './secure-oauth-fetch'
import { withRegisteredScope } from './bot-tool-oauth-scope'

/** What Orca registers as; each bot's registration carries its own name. */
function clientMetadata(
  redirectUri: string,
  metadata: AuthorizationServerMetadata,
  botFolder: string
): OAuthClientMetadata {
  const methods = metadata.token_endpoint_auth_methods_supported
  const method = methods?.includes('none')
    ? 'none'
    : methods?.includes('client_secret_post') && !methods.includes('client_secret_basic')
      ? 'client_secret_post'
      : undefined
  return {
    client_name: botClientName(botFolder),
    redirect_uris: [redirectUri],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    ...(method ? { token_endpoint_auth_method: method } : {})
  }
}

/**
 * Registers Orca for `scope`. A server that answers a scoped registration with an OAuth error
 * (e.g. `invalid_client_metadata`) is registered without one, as before scopes were sent.
 */
export async function registerOrcaClient(
  server: BotToolAuthServer,
  redirectUri: string,
  scope: string | undefined,
  botFolder: string,
  fetchFn: OAuthFetch
): Promise<OAuthClientInformationMixed> {
  const [{ registerClient }, { OAuthError }] = await Promise.all([
    import('@modelcontextprotocol/sdk/client/auth.js'),
    import('@modelcontextprotocol/sdk/server/auth/errors.js')
  ])
  const register = (registeredScope?: string) =>
    registerClient(server.issuer, {
      metadata: server.metadata,
      clientMetadata: clientMetadata(redirectUri, server.metadata, botFolder),
      scope: registeredScope,
      fetchFn
    })
  if (scope) {
    try {
      return withRegisteredScope(await register(scope), scope)
    } catch (error) {
      if (!(error instanceof OAuthError)) {
        throw new BotToolSignInError('unsupported')
      }
    }
  }
  try {
    return await register()
  } catch {
    throw new BotToolSignInError('unsupported')
  }
}
