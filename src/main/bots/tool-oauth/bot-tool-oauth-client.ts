// Which client Orca signs in to an app as: its published client ID metadata document where the server
// takes one, else a registration (RFC 7591) made for one exact redirect.
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationMixed,
  OAuthClientMetadata
} from '@modelcontextprotocol/sdk/shared/auth.js'
import type { BotToolOAuthRecord } from '../bot-tool-credentials'
import { orcaDocumentState } from './bot-tool-oauth-document'
import { takesClientMetadataDocument, type BotToolAuthServer } from './bot-tool-oauth-discovery'
import {
  BotToolSignInError,
  ORCA_CLIENT_METADATA_URL,
  keyOf,
  sameIssuer,
  type BotToolOAuthKey
} from './bot-tool-oauth'
import { declaresNoScope, registrationCovers, withRegisteredScope } from './bot-tool-oauth-scope'
import type { OAuthFetch } from './secure-oauth-fetch'

// Sign-ins begun with the document that never finished. A server that refuses it says so on its own
// page and tells Orca nothing, so the next try registers instead.
const unfinishedDocumentSignIns = new Set<string>()

export const documentSignInFinished = (key: BotToolOAuthKey): void => {
  unfinishedDocumentSignIns.delete(keyOf(key))
}

/** The client for a new sign-in. Throws `BotToolSignInError` when the server takes none of Orca's. */
export async function signInClient(
  key: BotToolOAuthKey,
  stored: BotToolOAuthRecord,
  need: BotToolAuthServer,
  request: {
    redirectUri: string
    wanted: string | undefined
    fetchFn: OAuthFetch
    signal?: AbortSignal
  }
): Promise<OAuthClientInformationMixed> {
  const registers = Boolean(need.metadata.registration_endpoint)
  const refused = registers && unfinishedDocumentSignIns.has(keyOf(key))
  if (takesClientMetadataDocument(need.metadata) && !refused) {
    const document = await orcaDocumentState(request.signal)
    // Unreachable from here says little about the server, which may hold a copy: it is still worth a
    // try where nothing else would sign in.
    if (document === 'served' || (document === 'unknown' && !registers)) {
      unfinishedDocumentSignIns.add(keyOf(key))
      return { client_id: ORCA_CLIENT_METADATA_URL }
    }
    if (!registers) {
      throw new BotToolSignInError('unavailable')
    }
  }
  // A registration is reused only for the issuer and exact redirect it was made for, and only if it
  // holds every scope now wanted.
  if (
    stored.client &&
    stored.client.client_id !== ORCA_CLIENT_METADATA_URL &&
    stored.issuer &&
    sameIssuer(stored.issuer, need.issuer) &&
    stored.redirectUri === request.redirectUri &&
    registrationCovers(stored.client, request.wanted, declaresNoScope(need.metadata))
  ) {
    return stored.client
  }
  return registerOrcaClient(need, request.redirectUri, request.wanted, request.fetchFn)
}

/** What Orca registers as: a public native client (RFC 8252) for one exact redirect. */
function clientMetadata(redirectUri: string, metadata: AuthorizationServerMetadata) {
  const methods = metadata.token_endpoint_auth_methods_supported
  const method = methods?.includes('none')
    ? 'none'
    : methods?.includes('client_secret_post') && !methods.includes('client_secret_basic')
      ? 'client_secret_post'
      : undefined
  return {
    client_name: 'Orca',
    redirect_uris: [redirectUri],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    ...(method ? { token_endpoint_auth_method: method } : {})
  } satisfies OAuthClientMetadata
}

/**
 * Registers Orca, naming `scope` unless `declaresNoScope`. A server that answers a scoped
 * registration with an OAuth error (e.g. `invalid_client_metadata`) is registered without one.
 */
async function registerOrcaClient(
  server: BotToolAuthServer,
  redirectUri: string,
  scope: string | undefined,
  fetchFn: OAuthFetch
): Promise<OAuthClientInformationMixed> {
  const [{ registerClient }, { OAuthError }] = await Promise.all([
    import('@modelcontextprotocol/sdk/client/auth.js'),
    import('@modelcontextprotocol/sdk/server/auth/errors.js')
  ])
  const register = (registeredScope?: string) =>
    registerClient(server.issuer, {
      metadata: server.metadata,
      clientMetadata: clientMetadata(redirectUri, server.metadata),
      scope: registeredScope,
      fetchFn
    })
  try {
    if (declaresNoScope(server.metadata)) {
      // A default scope it answers with is no limit on what sign-in may ask for.
      return { ...(await register()), scope: undefined }
    }
    return withRegisteredScope(await register(scope), scope)
  } catch (error) {
    if (!scope || declaresNoScope(server.metadata) || !(error instanceof OAuthError)) {
      throw new BotToolSignInError('unsupported')
    }
  }
  try {
    return await register()
  } catch {
    throw new BotToolSignInError('unsupported')
  }
}
