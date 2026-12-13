import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const AUTH_DIR_PARTS = ['CodeBuddyExtension', 'Data', 'Public', 'auth']
export const CODEBUDDY_CREDENTIAL_FILENAME = 'Tencent-Cloud.coding-copilot.info'

/** Only these hosts may receive the token; `auth.domain` must end with one of them. */
const ALLOWED_DOMAIN_SUFFIXES = [
  'codebuddy.cn',
  'codebuddy.ai',
  'workbuddy.cn',
  'copilot.tencent.com',
  'copilot-staging.tencent.com',
  'copilot.qq.com',
  'copilot-staging.qq.com'
]

export type CodebuddyCredentials = {
  accessToken: string
  uid: string
  domain: string | null
  /** Unix ms; absent or non-numeric means unknown. */
  expiresAt: number | null
  /** Unix ms; when passed the CLI cannot renew without a new sign-in. */
  refreshExpiresAt: number | null
}

export function getCodebuddyAuthDir(): string {
  const home = homedir()
  if (process.platform === 'darwin') {
    return join(home, 'Library', 'Application Support', ...AUTH_DIR_PARTS)
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA?.trim()
    return join(localAppData || join(home, 'AppData', 'Local'), ...AUTH_DIR_PARTS)
  }
  const dataHome = process.env.XDG_DATA_HOME?.trim()
  return join(dataHome || join(home, '.local', 'share'), ...AUTH_DIR_PARTS)
}

export function codebuddyCredentialWatchPaths(authDir: string | null | undefined): string[] {
  return authDir ? [join(authDir, CODEBUDDY_CREDENTIAL_FILENAME), authDir] : []
}

export type CodebuddyCredentialsReadResult =
  | { status: 'missing' }
  | { status: 'error'; error: string; digest: string }
  | { status: 'ok'; credentials: CodebuddyCredentials; digest: string }

function firstString(value: Record<string, unknown>, key: string): string | null {
  const raw = value[key]
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim()
  }
  // uid sometimes arrives as a number in other Tencent payloads; keep it as text.
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return String(raw)
  }
  return null
}

/** Control characters break HTTP header validation and leak the Authorization value into the thrown message. */
function hasControlChars(value: string): boolean {
  // oxlint-disable-next-line no-control-regex -- rejecting control characters is the point.
  return /[\u0000-\u001f\u007f]/.test(value)
}

function msTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function parseCodebuddyCredentials(raw: string): CodebuddyCredentials | null {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const auth = (value as Record<string, unknown>).auth
  const account = (value as Record<string, unknown>).account
  if (
    typeof auth !== 'object' ||
    auth === null ||
    typeof account !== 'object' ||
    account === null
  ) {
    return null
  }
  const accessToken = firstString(auth as Record<string, unknown>, 'accessToken')
  const uid = firstString(account as Record<string, unknown>, 'uid')
  if (!accessToken || !uid) {
    return null
  }
  if (hasControlChars(accessToken) || hasControlChars(uid)) {
    return null
  }
  return {
    accessToken,
    uid,
    domain: firstString(auth as Record<string, unknown>, 'domain'),
    expiresAt: msTimestamp((auth as Record<string, unknown>).expiresAt),
    refreshExpiresAt: msTimestamp((auth as Record<string, unknown>).refreshExpiresAt)
  }
}

function readErrorMessage(err: unknown): string {
  const message = (err as { message?: unknown } | null)?.message
  return typeof message === 'string' ? message : 'Unable to read CodeBuddy credentials'
}

function isMissingPathError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** Content digest of the credential version a request actually used; the rejection lock binds to it. */
export function digestCodebuddyCredential(raw: string): string {
  return createHash('sha256').update(raw).digest('hex')
}

/** Digest of the credential file as it sits on disk right now; null when it does not exist. */
export async function readCodebuddyCredentialDigest(authDir?: string): Promise<string | null> {
  let raw: string
  try {
    raw = await readFile(
      join(authDir ?? getCodebuddyAuthDir(), CODEBUDDY_CREDENTIAL_FILENAME),
      'utf-8'
    )
  } catch {
    return null
  }
  return digestCodebuddyCredential(raw)
}

export async function readCodebuddyCredentials(
  authDir?: string
): Promise<CodebuddyCredentialsReadResult> {
  let raw: string
  try {
    raw = await readFile(
      join(authDir ?? getCodebuddyAuthDir(), CODEBUDDY_CREDENTIAL_FILENAME),
      'utf-8'
    )
  } catch (err) {
    return isMissingPathError(err)
      ? { status: 'missing' }
      : { status: 'error', error: readErrorMessage(err), digest: '' }
  }
  const digest = digestCodebuddyCredential(raw)
  const credentials = parseCodebuddyCredentials(raw)
  return credentials
    ? { status: 'ok', credentials, digest }
    : { status: 'error', error: 'CodeBuddy credentials file is invalid', digest }
}

/** `auth.domain` → site root; unknown hosts never receive the token. */
export function resolveCodebuddyBaseUrl(domain: string | null | undefined): string | null {
  const host = domain?.trim().replace(/\.$/, '').toLowerCase() ?? ''
  if (!host || !/^[a-z0-9.-]+$/.test(host)) {
    return null
  }
  const allowed = ALLOWED_DOMAIN_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`)
  )
  return allowed ? `https://${host}` : null
}
