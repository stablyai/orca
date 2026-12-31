// Which scopes a stored client registration can be asked for. Servers that bind a client to its
// registered scopes reject an authorize request outside them (`invalid_scope`).
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationMixed
} from '@modelcontextprotocol/sdk/shared/auth.js'
import { usesClientMetadataDocument } from './bot-tool-oauth-discovery'

export const scopeTokens = (scope: string): string[] => scope.split(/\s+/).filter(Boolean)

/** The scope the server registered, or undefined when it did not say (older registrations). */
function registeredScope(client: OAuthClientInformationMixed): string | undefined {
  return 'scope' in client && typeof client.scope === 'string' ? client.scope : undefined
}

/**
 * Such a server signs in with Orca's client ID metadata document and takes clients that name no
 * scope, and may lock a named one on its consent screen. A server that also offers registration
 * keeps Orca as a registered client, so its registration still carries the requested scope.
 */
export const declaresNoScope = (metadata: AuthorizationServerMetadata): boolean =>
  usesClientMetadataDocument(metadata)

/** A registration is reusable only if it holds every scope now wanted, or none if `declaresNone`. */
export function registrationCovers(
  client: OAuthClientInformationMixed,
  wanted: string | undefined,
  declaresNone = false
): boolean {
  const registered = registeredScope(client)
  if (declaresNone) {
    return registered === undefined
  }
  if (!wanted || registered === undefined) {
    return true
  }
  const have = new Set(scopeTokens(registered))
  return scopeTokens(wanted).every((token) => have.has(token))
}

/** Records the scope we registered with when the server's response leaves it out. */
export function withRegisteredScope<T extends OAuthClientInformationMixed>(
  client: T,
  wanted: string | undefined
): T {
  return wanted && registeredScope(client) === undefined ? { ...client, scope: wanted } : client
}

/** The wanted scopes the registration actually holds: a server may register fewer than asked. */
export function authorizableScope(
  client: OAuthClientInformationMixed,
  wanted: string | undefined
): string | undefined {
  const registered = registeredScope(client)
  if (!wanted || registered === undefined) {
    return wanted
  }
  const have = new Set(scopeTokens(registered))
  return (
    scopeTokens(wanted)
      .filter((token) => have.has(token))
      .join(' ') || undefined
  )
}
