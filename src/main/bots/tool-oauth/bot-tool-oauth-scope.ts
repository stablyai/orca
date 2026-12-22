// Which scopes a stored client registration can be asked for. Servers that bind a client to its
// registered scopes reject an authorize request outside them (`invalid_scope`).
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationMixed
} from '@modelcontextprotocol/sdk/shared/auth.js'

export const scopeTokens = (scope: string): string[] => scope.split(/\s+/).filter(Boolean)

/** The scope the server registered, or undefined when it did not say (older registrations). */
function registeredScope(client: OAuthClientInformationMixed): string | undefined {
  return 'scope' in client && typeof client.scope === 'string' ? client.scope : undefined
}

/**
 * Whether Orca registers without naming a scope and only asks at sign-in. A server that takes client
 * ID metadata documents serves clients that declare none, and may lock a declared one on its consent
 * screen.
 */
export const declaresNoScope = (metadata: AuthorizationServerMetadata): boolean =>
  metadata.client_id_metadata_document_supported === true

/**
 * A registration is reusable only if every scope now wanted was registered with it, or none was
 * where Orca declares none.
 */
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
