import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { getMainHttpClient } from '../../../network/http-client'
import { extractOAuthClientCredentials } from './gemini-cli-oauth-extractor'
import { writeCredentialFileAtomic } from '../../../credentials/integration-credential-file'

const API_TIMEOUT_MS = 10_000
const OAUTH_CREDS_PATH = path.join(homedir(), '.gemini', 'oauth_creds.json')
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const LOAD_CODE_ASSIST_URL = 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist'

export type GeminiCredentials = {
  access_token: string
  refresh_token: string
  expiry_date: number
}

export type GoogleAuthEntry = {
  type: 'oauth'
  access: string
  expires: number
  refresh: string
}

type AuthJson = {
  google?: GoogleAuthEntry
  'opencode-go'?: { type: 'api'; key: string }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseGoogleAuthEntry(value: unknown): GoogleAuthEntry | undefined {
  if (!isRecord(value) || value.type !== 'oauth') {
    return undefined
  }
  if (
    typeof value.access === 'string' &&
    typeof value.expires === 'number' &&
    typeof value.refresh === 'string'
  ) {
    return {
      type: 'oauth',
      access: value.access,
      expires: value.expires,
      refresh: value.refresh
    }
  }
  return undefined
}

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
      const parsed: unknown = JSON.parse(raw)
      if (!isRecord(parsed)) {
        return null
      }
      const google = parseGoogleAuthEntry(parsed.google)
      return google ? { google } : {}
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
        continue
      }
      throw err
    }
  }

  return null
}

export async function readGeminiCredentials(): Promise<GeminiCredentials | null> {
  try {
    const raw = await readFile(OAUTH_CREDS_PATH, 'utf-8')
    const parsed: unknown = JSON.parse(raw)
    if (
      isRecord(parsed) &&
      typeof parsed.access_token === 'string' &&
      typeof parsed.refresh_token === 'string' &&
      typeof parsed.expiry_date === 'number'
    ) {
      return {
        access_token: parsed.access_token,
        refresh_token: parsed.refresh_token,
        expiry_date: parsed.expiry_date
      }
    }
    return null
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      return null
    }
    throw err
  }
}

// Atomic replacement must preserve owner-only credentials despite orcad's login umask (#31125).
export async function saveGeminiCredentials(creds: GeminiCredentials): Promise<void> {
  await writeCredentialFileAtomic(
    OAUTH_CREDS_PATH,
    Buffer.from(JSON.stringify(creds, null, 2), 'utf-8')
  )
}

export type RefreshTokenResult = {
  accessToken: string | null
  newRefreshToken: string | null
  expiresIn?: number
}

export async function refreshAccessToken(
  refreshToken: string,
  clientId: string,
  clientSecret: string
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
    signal: AbortSignal.timeout(API_TIMEOUT_MS)
  })

  if (!res.ok) {
    return { accessToken: null, newRefreshToken: null }
  }

  const data: unknown = await res.json()
  if (!isRecord(data)) {
    return { accessToken: null, newRefreshToken: null }
  }
  return {
    accessToken: typeof data.access_token === 'string' ? data.access_token : null,
    newRefreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : null,
    expiresIn: typeof data.expires_in === 'number' ? data.expires_in : undefined
  }
}

export async function loadProjectId(accessToken: string): Promise<string> {
  try {
    const res = await getMainHttpClient().fetch(LOAD_CODE_ASSIST_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`
      },
      body: JSON.stringify({ metadata: { ideType: 'GEMINI_CLI', pluginType: 'GEMINI' } }),
      signal: AbortSignal.timeout(API_TIMEOUT_MS)
    })

    if (!res.ok) {
      return ''
    }

    const data: unknown = await res.json()
    return isRecord(data) && typeof data.cloudaicompanionProject === 'string'
      ? data.cloudaicompanionProject
      : ''
  } catch {
    return ''
  }
}

export async function readGeminiAccountEmail(): Promise<string | null> {
  const candidates = [
    path.join(homedir(), '.gemini', 'google_accounts.json'),
    path.join(homedir(), '.gemini', 'oauth_creds.json')
  ]
  try {
    const raw = await readFile(candidates[0]!, 'utf-8')
    const parsed: unknown = JSON.parse(raw)
    if (isRecord(parsed) && typeof parsed.active === 'string' && parsed.active) {
      return parsed.active
    }
  } catch {
    // Fall through to id_token decoding
  }
  try {
    const raw = await readFile(candidates[1]!, 'utf-8')
    const parsed: unknown = JSON.parse(raw)
    if (isRecord(parsed) && typeof parsed.id_token === 'string') {
      const parts = parsed.id_token.split('.')
      if (parts[1]) {
        const payload: unknown = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf-8'))
        if (isRecord(payload) && typeof payload.email === 'string' && payload.email) {
          return payload.email
        }
      }
    }
  } catch {
    // Ignore decode error
  }
  return null
}

// A plain refresh token lets both credential-file formats share bundle extraction.
export async function tryRefreshTokenFromBundle(
  refreshToken: string,
  allowCliOAuth = true
): Promise<RefreshTokenResult | null> {
  if (!allowCliOAuth) {
    return null
  }
  const clientCreds = await extractOAuthClientCredentials()
  if (!clientCreds) {
    return null
  }

  return refreshAccessToken(refreshToken, clientCreds.clientId, clientCreds.clientSecret)
}
