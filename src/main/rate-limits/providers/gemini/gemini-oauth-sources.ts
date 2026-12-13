import { readFile } from 'node:fs/promises'
import * as z from 'zod'
import { homedir } from 'node:os'
import { defaultAgentHomeDir } from '../../../../shared/app-profiles/app-profile-homes'
import path from 'node:path'
import { getMainHttpClient } from '../../../network/http-client'
import { extractOAuthClientCredentials } from './gemini-cli-oauth-extractor'
import { writeCredentialFileAtomic } from '../../../credentials/integration-credential-file'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'

const API_TIMEOUT_MS = 10_000

/** Each request's deadline, ended early when the usage cycle is cancelled. */
export function requestSignal(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(API_TIMEOUT_MS)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}
const oauthCredsPath = (): string =>
  path.join(defaultAgentHomeDir('GEMINI_CLI_HOME', '.gemini'), 'oauth_creds.json')
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const LOAD_CODE_ASSIST_URL = 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist'

// Loose: a refreshed token is written back into Gemini CLI's own file, keeping its other fields.
const GeminiCredentialsSchema = lazyZodSchema(() =>
  z.looseObject({ access_token: z.string(), refresh_token: z.string(), expiry_date: z.number() })
)
export type GeminiCredentials = z.infer<typeof GeminiCredentialsSchema>

const GoogleAuthEntrySchema = lazyZodSchema(() =>
  z.object({
    type: z.literal('oauth'),
    access: z.string(),
    expires: z.number(),
    refresh: z.string()
  })
)
export type GoogleAuthEntry = z.infer<typeof GoogleAuthEntrySchema>

const AuthJsonSchema = lazyZodSchema(() =>
  z.object({ google: GoogleAuthEntrySchema.optional().catch(undefined) }).catch({})
)
type AuthJson = z.infer<typeof AuthJsonSchema>

const TokenRefreshResponseSchema = lazyZodSchema(() =>
  z.object({
    access_token: z.string().optional().catch(undefined),
    refresh_token: z.string().optional().catch(undefined),
    expires_in: z.number().optional().catch(undefined)
  })
)

const LoadCodeAssistResponseSchema = lazyZodSchema(() =>
  z.object({ cloudaicompanionProject: z.string() })
)

export async function readAuthJson(): Promise<AuthJson | null> {
  const candidates = [
    process.env.APPDATA ? path.join(process.env.APPDATA, 'opencode', 'auth.json') : null,
    process.env.XDG_DATA_HOME
      ? path.join(process.env.XDG_DATA_HOME, 'opencode', 'auth.json')
      : null,
    path.join(homedir(), '.local', 'share', 'opencode', 'auth.json'),
    path.join(homedir(), 'Library', 'Application Support', 'opencode', 'auth.json')
  ].filter((candidate): candidate is string => candidate !== null)

  for (const candidate of candidates) {
    try {
      const raw = await readFile(candidate, 'utf-8')
      return AuthJsonSchema.parse(JSON.parse(raw))
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
        continue
      }
      throw err
    }
  }

  return null
}

/** Gemini CLI's own login, with the text it was read from so a write back can't replace a newer one. */
export type GeminiCredentialsSnapshot = { credentials: GeminiCredentials; raw: string }

export async function readGeminiCredentials(): Promise<GeminiCredentialsSnapshot | null> {
  try {
    const raw = await readFile(oauthCredsPath(), 'utf-8')
    const parsed = GeminiCredentialsSchema.safeParse(JSON.parse(raw))
    return parsed.success ? { credentials: parsed.data, raw } : null
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      return null
    }
    throw err
  }
}

// Atomic replacement must preserve owner-only credentials despite orcad's login umask (#31125).
/** Publishes only while the file still holds `readFrom`, so a sign-in or sign-out Gemini CLI made
 *  meanwhile is kept; returns the snapshot now on disk, or null when the file changed. */
export async function saveGeminiCredentials(
  credentials: GeminiCredentials,
  readFrom: string
): Promise<GeminiCredentialsSnapshot | null> {
  const raw = JSON.stringify(credentials, null, 2)
  const unchanged = async (): Promise<boolean> =>
    (await readFile(oauthCredsPath(), 'utf-8').catch(() => null)) === readFrom
  const published = await writeCredentialFileAtomic(
    oauthCredsPath(),
    Buffer.from(raw, 'utf-8'),
    unchanged
  )
  return published ? { credentials, raw } : null
}

export type RefreshTokenResult = {
  accessToken: string | null
  newRefreshToken: string | null
  expiresIn?: number
}

export async function refreshAccessToken(
  refreshToken: string,
  clientId: string,
  clientSecret: string,
  signal?: AbortSignal
): Promise<RefreshTokenResult> {
  const res = await getMainHttpClient().fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token'
    }).toString(),
    signal: requestSignal(signal)
  })

  if (!res.ok) {
    return { accessToken: null, newRefreshToken: null }
  }

  const data = TokenRefreshResponseSchema.safeParse(await res.json())
  return {
    accessToken: data.success ? (data.data.access_token ?? null) : null,
    newRefreshToken: data.success ? (data.data.refresh_token ?? null) : null,
    expiresIn: data.success ? data.data.expires_in : undefined
  }
}

export async function loadProjectId(accessToken: string, signal?: AbortSignal): Promise<string> {
  const res = await getMainHttpClient().fetch(LOAD_CODE_ASSIST_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify({ metadata: { ideType: 'GEMINI_CLI', pluginType: 'GEMINI' } }),
    signal: requestSignal(signal)
  })

  if (!res.ok) {
    throw new Error(`Failed to load Gemini project ID (HTTP ${res.status})`)
  }

  const data = LoadCodeAssistResponseSchema.safeParse(await res.json())
  if (!data.success) {
    throw new Error('Gemini project ID not found in API response')
  }
  return data.data.cloudaicompanionProject
}

// A plain refresh token lets both credential-file formats share bundle extraction.
export async function tryRefreshTokenFromBundle(
  refreshToken: string,
  allowCliOAuth = true,
  signal?: AbortSignal
): Promise<RefreshTokenResult | null> {
  if (!allowCliOAuth) {
    return null
  }
  const clientCreds = await extractOAuthClientCredentials()
  if (!clientCreds || signal?.aborted) {
    return null
  }

  return refreshAccessToken(refreshToken, clientCreds.clientId, clientCreds.clientSecret, signal)
}
