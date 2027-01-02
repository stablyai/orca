// Orca as the OAuth client of a bot's app: one sign-in per bot and tool, kept on the host, refreshed
// and revoked here, so the bot's agent (Claude or Codex) never holds a token. OAuth 2.1 with PKCE
// (RFC 7636), a client ID metadata document or dynamic registration (RFC 7591), resource indicators
// (RFC 8707), issuer checks (RFC 9207) and revocation (RFC 7009), following the MCP authorization
// spec. This file holds what the sign-in, token and revocation modules share.
import type { BotToolSignInFailed, BotToolSignInFailure } from '#shared/bot-tool-sign-in'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { AuthorizationServerMetadata } from '@modelcontextprotocol/sdk/shared/auth.js'
import { canSeal } from '../tools/bot-tool-credential-envelope'
import {
  botToolCredentialsTransaction,
  type BotToolOAuthEntry,
  type BotToolOAuthRecord
} from '../tools/bot-tool-credentials'
import type { BotToolDiscoveryOptions } from './bot-tool-oauth-discovery'
import { secureOAuthFetch, type OAuthFetch } from './secure-oauth-fetch'
import type { AddressLookup } from './oauth-endpoint-address'

/** One bot's credential: the host folder it belongs to and its id there. */
export type BotToolOAuthKey = {
  folder: string
  credentialId: string
  /**
   * The tool's address and what is stored for it (null for nothing) when its saved login is lost:
   * only a finished sign-in replaces that, and only while the same is still stored.
   */
  lost?: { url: string; envelope: string | null }
}

/**
 * The sign-in a new one starts from: `stored`, or a signed-out one when the saved login is lost. Throws
 * when a lost login's entry opens after all: it is another sign-in's, never this one's to replace.
 */
export function signInToStart(
  { lost }: BotToolOAuthKey,
  stored: BotToolOAuthEntry | null
): BotToolOAuthEntry | null {
  if (!lost) {
    return stored
  }
  if (stored) {
    throw new BotToolSignInError('superseded')
  }
  return { url: lost.url, grant: 0, revision: 0, record: { resource: lost.url } }
}

/** A usable access token and the sign-in it belongs to. */
export type BotToolGrant = { token: string; grant: number }

/** A failure with a fixed code; its message never carries provider text, a URL or a secret. */
export class BotToolSignInError extends Error implements BotToolSignInFailed {
  constructor(
    readonly code: BotToolSignInFailure,
    readonly privateOrigin?: string
  ) {
    super(`Sign-in failed: ${code}`)
  }
}

/** Before any request: tokens can't be saved without a keyring, so the app's grant would be orphaned. */
export function requireSignInKeyring(): void {
  if (!canSeal()) {
    throw new BotToolSignInError('no-keyring')
  }
}

/** Test seams; production uses Orca's HTTP client, the system resolver and the clock. */
type BotToolOAuthDeps = {
  fetch?: OAuthFetch
  /** Reads Orca's own client ID metadata document. */
  documentFetch?: OAuthFetch
  lookup?: AddressLookup
  now?: () => number
}
let deps: BotToolOAuthDeps = {}
export function setBotToolOAuthDeps(next: BotToolOAuthDeps): void {
  deps = next
}
export const documentFetch = (): OAuthFetch | undefined => deps.documentFetch ?? deps.fetch
export const now = (): number => (deps.now ?? Date.now)()

/**
 * Orca's client ID metadata document (`docs/site/public/docs/oauth/client-metadata.json`), and so
 * its `client_id` at servers that fetch clients by URL. Never move it: stored sign-ins name it.
 */
export const ORCA_CLIENT_METADATA_URL = 'https://orca.dev/docs/oauth/client-metadata.json'

export const ATTEMPT_TTL_MS = 5 * 60_000
export const TOKEN_DEADLINE_MS = 15_000
export const REVOKE_DEADLINE_MS = 5_000
/** Refreshed this long before it expires, so a call that starts now doesn't carry a dying token. */
const REFRESH_MARGIN_MS = 60_000

export const keyOf = (key: BotToolOAuthKey): string => `${key.folder}\0${key.credentialId}`

export function fetchFor(resource: string, signal?: AbortSignal): OAuthFetch {
  return secureOAuthFetch({
    resource,
    ...(signal ? { signal } : {}),
    ...(deps.lookup ? { lookup: deps.lookup } : {}),
    ...(deps.fetch ? { fetch: deps.fetch } : {})
  })
}

export const discoveryOptions = (signal?: AbortSignal): BotToolDiscoveryOptions => ({
  ...(signal ? { signal } : {}),
  ...(deps.lookup ? { lookup: deps.lookup } : {}),
  ...(deps.fetch ? { fetch: deps.fetch } : {})
})

const MetadataExtras = lazyZodSchema(() =>
  z.looseObject({
    revocation_endpoint: z.string().optional().catch(undefined),
    revocation_endpoint_auth_methods_supported: z.array(z.string()).optional().catch(undefined),
    authorization_response_iss_parameter_supported: z.boolean().optional().catch(undefined)
  })
)

/** Fields only the OAuth (not OIDC) metadata shape declares, read from either. */
export const extra = (metadata: AuthorizationServerMetadata) => MetadataExtras.parse(metadata)

/** Issuer identifiers compare as exact strings (RFC 8414 §3.3, RFC 9207 §2.4): no normalizing. */
export const sameIssuer = (left: string, right: string): boolean => left === right

/**
 * Whether two sign-ins hold one client: the same client id at the same issuer. Orca's client ID
 * metadata document is one client id at every server.
 */
export const sameClient = (
  left: Pick<BotToolOAuthRecord, 'client' | 'issuer'>,
  right: Pick<BotToolOAuthRecord, 'client' | 'issuer'>
): boolean =>
  left.client !== undefined &&
  left.client.client_id === right.client?.client_id &&
  left.issuer !== undefined &&
  right.issuer !== undefined &&
  sameIssuer(left.issuer, right.issuer)

export function inTransaction<T>(key: BotToolOAuthKey, work: () => Promise<T> | T): Promise<T> {
  return botToolCredentialsTransaction(key.folder, work)
}

export function expiring(record: BotToolOAuthRecord, margin = REFRESH_MARGIN_MS): boolean {
  const seconds = record.tokens?.expires_in
  // A token that states no lifetime is taken at its word, not refreshed on a guess.
  if (seconds === undefined || record.obtainedAt === undefined) {
    return false
  }
  return record.obtainedAt + seconds * 1000 - margin <= now()
}
