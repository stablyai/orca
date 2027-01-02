import { readFile, stat } from 'node:fs/promises'
import { z } from 'zod'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { readKeychainPassword } from '../../../macos-keychain/generic-password'
import { readCursorLinuxKeyringSecret } from './cursor-linux-keyring'
import type { CursorKeychainPrompt } from './cursor-keychain-prompt'
import { decodeCursorIdeToken, readCursorWindowsDpapiSecret } from './cursor-windows-safe-storage'
import {
  getCursorCliAuthPath,
  getCursorCliConfigPath,
  getCursorDesktopStateDbPath,
  type CursorAuthSource
} from './cursor-auth-paths'
import type { CursorDesktopProfile } from '../../../foreign-sqlite-readers/cursor-profile-result'
import { readCursorDesktopProfile } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import {
  clearRejectedCursorTokens,
  isCursorSessionTokenExpired,
  isCursorTokenRejected,
  parseCursorSessionToken,
  type CursorSessionToken
} from './cursor-session-token'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'

// cursor-agent 2026.06+ stores tokens in Keychain instead of auth.json.
const KEYCHAIN_SERVICE = 'cursor-access-token'
const KEYCHAIN_ACCOUNT = 'cursor-user'
const KEYCHAIN_PERMISSION_NEEDED =
  "Refresh Cursor usage to let Orca read Cursor's Keychain entry on the Mac"

export type CursorIdentity = {
  email: string | null
  displayName: string | null
  membershipType: string | null
  subscriptionStatus: string | null
  teamId: string | null
}

export type CursorAuthSession = CursorIdentity & {
  token: CursorSessionToken
  source: CursorAuthSource
}

export type CursorAuthReadResult =
  | { status: 'missing' }
  | {
      status: 'error'
      error: string
      failureKind?: 'keychain-unavailable' | 'keychain-permission-needed'
    }
  | { status: 'ok'; session: CursorAuthSession }

const EMPTY_IDENTITY: CursorIdentity = {
  email: null,
  displayName: null,
  membershipType: null,
  subscriptionStatus: null,
  teamId: null
}

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function cursorTeamId(value: unknown): string | null {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : Number.NaN
  return Number.isSafeInteger(numeric) && numeric > 0 ? String(numeric) : null
}

const cliConfigSchema = lazyZodSchema(() =>
  z.object({
    authInfo: z
      .object({
        email: z.unknown(),
        displayName: z.unknown(),
        teamId: z.unknown(),
        activeTeamId: z.unknown(),
        authId: z.unknown()
      })
      .partial()
      .optional()
  })
)

// Linux/Windows cursor-agent keep this shape in the OS secret store; auth.json keeps only `storedIn`.
const cliAuthFileSchema = lazyZodSchema(() =>
  z.object({ accessToken: z.unknown(), storedIn: z.unknown() }).partial()
)

/** `cli-config.json` carries the signed-in identity for keychain-backed CLI sessions. */
export async function readCursorCliIdentity(
  configPath = getCursorCliConfigPath(),
  tokenSubject?: string
): Promise<CursorIdentity> {
  try {
    const parsed = cliConfigSchema.safeParse(
      JSON.parse(withoutByteOrderMark(await readFile(configPath, 'utf8')))
    )
    if (!parsed.success) {
      return { ...EMPTY_IDENTITY }
    }
    const authInfo = parsed.data.authInfo
    const authId = nonEmpty(authInfo?.authId)
    // A team id is only for the account whose authId matches this token.
    const teamId =
      tokenSubject && authId === tokenSubject
        ? (cursorTeamId(authInfo?.activeTeamId) ?? cursorTeamId(authInfo?.teamId))
        : null
    return {
      ...EMPTY_IDENTITY,
      email: nonEmpty(authInfo?.email),
      displayName: nonEmpty(authInfo?.displayName),
      teamId
    }
  } catch {
    return { ...EMPTY_IDENTITY }
  }
}

type TokenReadResult =
  | { status: 'missing' }
  | { status: 'error'; error: string }
  | { status: 'ok'; token: string }

type CliFileReadResult = TokenReadResult | { status: 'in-keyring' }

function parseCliCredentials(text: string): CliFileReadResult {
  const parsed = cliAuthFileSchema.safeParse(JSON.parse(withoutByteOrderMark(text)))
  const token = parsed.success ? parsed.data.accessToken : null
  if (typeof token === 'string' && token.length > 0) {
    return { status: 'ok', token }
  }
  return parsed.success && parsed.data.storedIn === 'os-secret-store'
    ? { status: 'in-keyring' }
    : { status: 'missing' }
}

// Providers may prompt on each search (KeePassXC unlock-before-search), so every outcome, failures included,
// is reused until cursor-agent rewrites auth.json; concurrent reads for the same mtime share one secret-tool run.
// Explicit user refreshes may retry a settled non-ok outcome so unlocking the keyring recovers without rewriting auth.json.
let linuxKeyringRead: {
  authPath: string
  authMtimeMs: number
  result: Promise<TokenReadResult>
  settledStatus?: TokenReadResult['status']
} | null = null

function tokenFromSecret(secret: string): TokenReadResult {
  try {
    const parsed = parseCliCredentials(secret)
    return parsed.status === 'ok' ? parsed : { status: 'missing' }
  } catch {
    return { status: 'missing' }
  }
}

async function readLinuxKeyringToken(
  authPath: string,
  cliFile: CliFileReadResult,
  retryFailure: boolean
): Promise<TokenReadResult> {
  // Only cursor-agent's auth.json marker justifies reading the keyring.
  if (cliFile.status !== 'in-keyring') {
    return { status: 'missing' }
  }
  let authMtimeMs: number
  try {
    // cursor-agent rewrites auth.json after every keyring write, so its mtime versions the secret.
    authMtimeMs = (await stat(authPath)).mtimeMs
  } catch {
    return { status: 'missing' }
  }
  const shouldRetrySettledFailure =
    retryFailure &&
    linuxKeyringRead?.settledStatus !== undefined &&
    linuxKeyringRead.settledStatus !== 'ok'
  if (
    linuxKeyringRead?.authPath !== authPath ||
    linuxKeyringRead.authMtimeMs !== authMtimeMs ||
    shouldRetrySettledFailure
  ) {
    const entry: NonNullable<typeof linuxKeyringRead> = {
      authPath,
      authMtimeMs,
      result: readCursorLinuxKeyringSecret()
        .then((read): TokenReadResult =>
          read.status === 'ok' ? tokenFromSecret(read.secret) : read
        )
        .then((outcome) => {
          entry.settledStatus = outcome.status
          return outcome
        })
    }
    linuxKeyringRead = entry
  }
  return linuxKeyringRead.result
}

async function readWindowsDpapiToken(
  authPath: string,
  cliFile: CliFileReadResult
): Promise<CliFileReadResult> {
  if (cliFile.status !== 'in-keyring') {
    return cliFile
  }
  const secret = await readCursorWindowsDpapiSecret(authPath)
  return secret.status === 'ok' ? tokenFromSecret(secret.secret) : secret
}

async function readKeychainToken(): Promise<TokenReadResult> {
  if (process.platform !== 'darwin') {
    return { status: 'missing' }
  }
  try {
    const token = await readKeychainPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)
    return token ? { status: 'ok', token } : { status: 'missing' }
  } catch {
    // Locked/denied Keychain must not mask readable auth.json.
    return { status: 'error', error: 'Unable to read the Cursor login from the macOS Keychain' }
  }
}

async function readCliFileToken(authPath: string): Promise<CliFileReadResult> {
  try {
    return parseCliCredentials(await readFile(authPath, 'utf8'))
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { status: 'missing' }
    }
    // Filesystem errors include paths; keep usernames out of account state.
    return {
      status: 'error',
      error:
        error instanceof SyntaxError
          ? 'Cursor CLI auth file is invalid'
          : 'Unable to read the Cursor CLI auth file'
    }
  }
}

function sessionFrom(
  raw: string,
  source: CursorAuthSource,
  identity: CursorIdentity
): CursorAuthSession | null {
  const token = parseCursorSessionToken(raw)
  return token ? { ...identity, token, source } : null
}

function desktopIdentity(profile: CursorDesktopProfile): CursorIdentity {
  return {
    email: profile.email,
    displayName: null,
    membershipType: profile.membershipType,
    subscriptionStatus: profile.subscriptionStatus,
    teamId: profile.teamId ?? null
  }
}

export type CursorAuthReadOptions = {
  prompt?: CursorKeychainPrompt
  /** A person asked for this read, so macOS may ask them about Cursor's Keychain entry. */
  asked?: boolean
  cliAuthPath?: string
  cliConfigPath?: string
  desktopStateDbPath?: string
  /** Bypass a settled non-ok Linux keyring cache entry (e.g. on an explicit user refresh after unlocking). */
  retryLinuxKeyringError?: boolean
  /** Skip tokens already rejected by Cursor (HTTP 401) so lower-priority IDE/CLI sessions can serve as fallback. */
  excludeTokens?: ReadonlySet<string>
}

/** Prefer live CLI sessions (OS secret store, then legacy auth.json), then IDE sessions; never refresh or write credentials. */
export async function readCursorAuthSession(
  options: CursorAuthReadOptions = {}
): Promise<CursorAuthReadResult> {
  const cliAuthPath = options.cliAuthPath ?? getCursorCliAuthPath()
  const cliConfigPath = options.cliConfigPath ?? getCursorCliConfigPath()
  const desktopDbPath = options.desktopStateDbPath ?? getCursorDesktopStateDbPath()
  if (options.retryLinuxKeyringError === true) {
    clearRejectedCursorTokens()
  }
  const errors: string[] = []
  // A live lower-priority session outranks an expired or previously 401-rejected CLI token.
  let expired: CursorAuthSession | null = null
  let rejected: CursorAuthSession | null = null
  const takeLive = (session: CursorAuthSession | null): CursorAuthSession | null => {
    if (!session || options.excludeTokens?.has(session.token.raw)) {
      return null
    }
    if (isCursorSessionTokenExpired(session.token)) {
      expired ??= session
      return null
    }
    if (isCursorTokenRejected(session.token.raw)) {
      rejected ??= session
      return null
    }
    return session
  }

  let cliFilePromise: Promise<CliFileReadResult> | undefined
  const readCliFile = (): Promise<CliFileReadResult> =>
    (cliFilePromise ??= readCliFileToken(cliAuthPath))
  const keychainRead =
    process.platform === 'linux'
      ? await readLinuxKeyringToken(
          cliAuthPath,
          await readCliFile(),
          options.retryLinuxKeyringError === true
        )
      : await readKeychainToken()
  if (keychainRead.status === 'error') {
    errors.push(keychainRead.error)
  }
  if (keychainRead.status === 'ok') {
    const session = takeLive(
      sessionFrom(
        keychainRead.token,
        'keychain',
        await readCursorCliIdentity(
          cliConfigPath,
          parseCursorSessionToken(keychainRead.token)?.subject
        )
      )
    )
    if (session) {
      return { status: 'ok', session }
    }
  }

  const cliFileResult = await readCliFile()
  const cliRead =
    process.platform === 'win32'
      ? await readWindowsDpapiToken(cliAuthPath, cliFileResult)
      : cliFileResult
  if (cliRead.status === 'error') {
    errors.push(cliRead.error)
  } else if (cliRead.status === 'ok') {
    const session = takeLive(
      sessionFrom(
        cliRead.token,
        'cli',
        await readCursorCliIdentity(cliConfigPath, parseCursorSessionToken(cliRead.token)?.subject)
      )
    )
    if (session) {
      return { status: 'ok', session }
    }
  }

  // Busy IDE databases are transient; reporting their lock would leave unrelated IDE users with a permanent alert.
  const desktopRead = await readCursorDesktopProfile(desktopDbPath)
  if (desktopRead.status === 'ok' && desktopRead.profile.accessToken) {
    const stored = desktopRead.profile.accessToken
    // A failed key read may hide a live IDE sign-in, so it outranks expired-login guidance.
    const ideToken = await decodeCursorIdeToken(
      stored,
      desktopDbPath,
      options.retryLinuxKeyringError === true,
      options.prompt,
      options.asked === true || options.prompt !== undefined
    )
    if (ideToken.status === 'needs-permission') {
      return {
        status: 'error',
        error: KEYCHAIN_PERMISSION_NEEDED,
        failureKind: 'keychain-permission-needed'
      }
    }
    if (process.platform === 'darwin' && ideToken.status !== 'ok') {
      const error = 'error' in ideToken ? ideToken.error : 'Unable to decrypt the Cursor IDE login'
      return { status: 'error', error, failureKind: 'keychain-unavailable' }
    }
    if (ideToken.status === 'error') {
      return { status: 'error', error: ideToken.error }
    }
    const session =
      ideToken.status === 'ok'
        ? takeLive(sessionFrom(ideToken.token, 'desktop', desktopIdentity(desktopRead.profile)))
        : null
    if (session) {
      return { status: 'ok', session }
    }
  }

  // With no live token, return a previously rejected or expired session so the fetcher can offer login guidance.
  const stale = rejected ?? expired
  if (stale) {
    return { status: 'ok', session: stale }
  }

  const firstError = errors[0]
  return firstError === undefined ? { status: 'missing' } : { status: 'error', error: firstError }
}
