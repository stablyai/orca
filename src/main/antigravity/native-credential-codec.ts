const MAX_CREDENTIAL_BYTES = 64 * 1024
const MAX_EMAIL_LENGTH = 320

function invalidCredential(): Error {
  return new Error('Antigravity credentials could not be decoded.')
}

function decodeUtf8(bytes: Buffer): string {
  const text = bytes.toString('utf8')
  if (!Buffer.from(text, 'utf8').equals(bytes)) {
    throw invalidCredential()
  }
  return text
}

export function decodeAntigravityKeychainValue(value: string): string {
  if (Buffer.byteLength(value) > MAX_CREDENTIAL_BYTES) {
    throw invalidCredential()
  }
  const trimmed = value.trim()
  if (trimmed.startsWith('go-keyring-base64:')) {
    const encoded = trimmed.slice('go-keyring-base64:'.length)
    const bytes = Buffer.from(encoded, 'base64')
    if (!encoded || bytes.toString('base64') !== encoded) {
      throw invalidCredential()
    }
    return decodeUtf8(bytes)
  }
  if (trimmed.startsWith('go-keyring-encoded:')) {
    const encoded = trimmed.slice('go-keyring-encoded:'.length)
    if (!/^(?:[\da-f]{2})+$/i.test(encoded)) {
      throw invalidCredential()
    }
    return decodeUtf8(Buffer.from(encoded, 'hex'))
  }
  return trimmed
}

export function encodeAntigravityKeychainValue(contents: string): string {
  if (Buffer.byteLength(contents) > MAX_CREDENTIAL_BYTES) {
    throw invalidCredential()
  }
  return `go-keyring-base64:${Buffer.from(contents, 'utf8').toString('base64')}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export type AntigravityCredentialIdentity = {
  issuer: 'https://accounts.google.com'
  subject: string
  email: string | null
}

export function readGoogleIdentityClaims(claims: unknown): AntigravityCredentialIdentity | null {
  if (!isRecord(claims) || typeof claims.sub !== 'string' || !claims.sub.trim()) {
    return null
  }
  return {
    issuer: 'https://accounts.google.com',
    subject: claims.sub,
    email:
      claims.email_verified === true && typeof claims.email === 'string' && claims.email.trim()
        ? claims.email
        : null
  }
}

// Unverified claims label local accounts; they never authorize operations.
function readIdentity(idToken: unknown): AntigravityCredentialIdentity | null {
  if (typeof idToken !== 'string') {
    return null
  }
  const parts = idToken.split('.')
  if (parts.length !== 3 || !/^[\w-]+$/.test(parts[1])) {
    return null
  }
  try {
    const claims: unknown = JSON.parse(decodeUtf8(Buffer.from(parts[1], 'base64url')))
    return isRecord(claims) &&
      ['accounts.google.com', 'https://accounts.google.com'].includes(String(claims.iss))
      ? readGoogleIdentityClaims(claims)
      : null
  } catch {
    return null
  }
}

export type AntigravityNativeCredential = {
  contents: string
  authMethod: string
  identity: AntigravityCredentialIdentity | null
  accessToken: string
  refreshToken: string | null
  /** When the stored access token stops working (agy's `expiry`); null when agy saved none. */
  accessTokenExpiresAt: number | null
  /** agy 1.5.30+ unified sign-in, kept apart from the legacy login in its own slot. */
  unified: boolean
  /** Backend-decoded `id_token_email` when validated as a display email; null when absent/invalid. */
  credentialEmail?: string | null
}

// agy writes Go's zero time ("0001-01-01T00:00:00Z") for a token with no expiry.
function readExpiry(expiry: unknown): number | null {
  const time = typeof expiry === 'string' ? Date.parse(expiry) : Number.NaN
  return Number.isFinite(time) && time > 0 ? time : null
}

export function projectAntigravityNativeCredential(
  contents: string,
  token: {
    authMethod: string
    accessToken: string
    refreshToken: string | null
    idToken: unknown
    expiry?: unknown
    unified?: boolean
    credentialEmail?: unknown
  }
): AntigravityNativeCredential {
  if (Buffer.byteLength(contents) > MAX_CREDENTIAL_BYTES || !token.accessToken.trim()) {
    throw invalidCredential()
  }
  const email =
    typeof token.credentialEmail === 'string' ? normalizeDisplayEmail(token.credentialEmail) : null
  return {
    contents,
    authMethod: token.authMethod,
    identity: readIdentity(token.idToken),
    accessToken: token.accessToken,
    refreshToken: token.refreshToken || null,
    accessTokenExpiresAt: readExpiry(token.expiry),
    unified: token.unified === true,
    ...(token.credentialEmail !== undefined ? { credentialEmail: email } : {})
  }
}

export function parseAntigravityNativeCredential(contents: string): AntigravityNativeCredential {
  if (Buffer.byteLength(contents) > MAX_CREDENTIAL_BYTES) {
    throw invalidCredential()
  }
  let value: unknown
  try {
    value = JSON.parse(contents)
  } catch {
    throw invalidCredential()
  }
  if (!isRecord(value)) {
    throw invalidCredential()
  }
  // agy's legacy OAuth grants retain an empty auth method when rewritten as StoredToken.
  // A unified marker makes it a StoredToken even without its nested token, which then fails.
  const legacy = !('token' in value) && !('auth_method' in value) && value.unified !== true
  const token = legacy ? value : value.token
  const authMethod = value.auth_method ?? ''
  if (
    typeof authMethod !== 'string' ||
    (!legacy &&
      value.unified !== undefined &&
      value.unified !== null &&
      typeof value.unified !== 'boolean') ||
    !isRecord(token) ||
    typeof token.access_token !== 'string' ||
    !token.access_token.trim()
  ) {
    throw invalidCredential()
  }
  return projectAntigravityNativeCredential(contents, {
    authMethod,
    idToken: value.id_token ?? token.id_token,
    accessToken: token.access_token,
    refreshToken:
      typeof token.refresh_token === 'string' && token.refresh_token ? token.refresh_token : null,
    expiry: token.expiry,
    unified: value.unified === true,
    credentialEmail: readAgyCredentialEmail(contents)
  })
}

function isDisplayEmail(email: string): boolean {
  if (email.length === 0 || email.length > MAX_EMAIL_LENGTH || /\s/.test(email)) {
    return false
  }
  let atIndex = -1
  for (let i = 0; i < email.length; i++) {
    const code = email.charCodeAt(i)
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return false
    }
    if (code === 0x40) {
      if (atIndex !== -1) {
        return false
      }
      atIndex = i
    }
  }
  return atIndex > 0 && atIndex < email.length - 1
}

function normalizeDisplayEmail(raw: string): string | null {
  const email = raw.trim()
  return isDisplayEmail(email) ? email : null
}

// Match Go's encoding/json and native-windows-token-decode field-order precedence (last match wins).
function readCaseInsensitiveField(record: Record<string, unknown>, key: string): unknown {
  let found: unknown = undefined
  for (const entry of Object.keys(record)) {
    if (entry.toLowerCase() === key) {
      found = record[entry]
    }
  }
  return found
}

// Display-only fallback for credentials whose id_token was omitted or stripped on refresh.
export function readAgyCredentialEmail(contents: string): string | null {
  if (Buffer.byteLength(contents) > MAX_CREDENTIAL_BYTES) {
    return null
  }
  let value: unknown
  try {
    value = JSON.parse(contents)
  } catch {
    return null
  }
  if (!isRecord(value)) {
    return null
  }
  const token = readCaseInsensitiveField(value, 'token')
  const rawEmail =
    readCaseInsensitiveField(value, 'id_token_email') ??
    (isRecord(token) ? readCaseInsensitiveField(token, 'id_token_email') : undefined)
  return typeof rawEmail === 'string' ? normalizeDisplayEmail(rawEmail) : null
}

/** Backend-decoded `id_token_email` when available, otherwise parsed from raw JSON contents. */
export function resolveCredentialEmail(
  credential: Pick<AntigravityNativeCredential, 'contents' | 'credentialEmail'>
): string | null {
  return credential.credentialEmail !== undefined
    ? credential.credentialEmail
    : readAgyCredentialEmail(credential.contents)
}

// Display-only fallback for saved accounts without a verified email or subject.
export function resolveStoredAntigravityEmail(account: {
  email: string | null
  subject: string | null
  credentials: string
}): string | null {
  return account.email ?? (account.subject ? null : readAgyCredentialEmail(account.credentials))
}

// Display-only email for the active agy login: verified identity/saved email wins; id_token_email is used only when neither has a verified subject.
export function resolveAntigravityLoginEmail(
  current: Pick<AntigravityNativeCredential, 'identity' | 'contents'>,
  matched?: { email: string | null; subject: string | null; credentials: string }
): string | null {
  if (current.identity) {
    return current.identity.email ?? matched?.email ?? null
  }
  if (matched) {
    return (
      matched.email ??
      (matched.subject
        ? null
        : (readAgyCredentialEmail(current.contents) ?? readAgyCredentialEmail(matched.credentials)))
    )
  }
  return readAgyCredentialEmail(current.contents)
}
