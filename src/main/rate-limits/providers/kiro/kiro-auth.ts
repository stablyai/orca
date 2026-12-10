import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { readKiroCliCredentials } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import type {
  KiroCliAuthKind,
  KiroCliCredentialsReadResult
} from '../../../foreign-sqlite-readers/kiro-cli-credentials-result'

export type KiroCredentialSource = 'kiro-cli' | 'kiro-ide'

export type KiroAuthSession = {
  accessToken: string
  expiresAt: string | null
  profileArn: string | null
  region: string | null
  source: KiroCredentialSource
  authKind: KiroCliAuthKind | 'ide'
}

export type KiroAuthReadResult =
  | { status: 'missing' }
  | { status: 'error'; error: string }
  | { status: 'ok'; session: KiroAuthSession }

export type KiroAuthReadOptions = {
  dbPaths?: readonly string[]
  ideTokenPath?: string
  readCliCredentials?: (dbPath: string) => Promise<KiroCliCredentialsReadResult>
  readIdeFile?: (path: string) => Promise<string>
  nowMs?: number
}

// Allowlist fields so refreshToken never survives parsing.
const ideTokenSchema = lazyZodSchema(() =>
  z.object({
    accessToken: z.string().min(1).optional(),
    access_token: z.string().min(1).optional(),
    expiresAt: z.string().min(1).optional(),
    expires_at: z.string().min(1).optional(),
    profileArn: z.string().min(1).optional(),
    profile_arn: z.string().min(1).optional(),
    region: z.string().min(1).optional()
  })
)

export function resolveKiroCliDatabasePaths(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform
): string[] {
  if (platform === 'win32') {
    return [join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'kiro-cli', 'data.sqlite3')]
  }
  const xdgPath = join(
    env.XDG_DATA_HOME || join(home, '.local', 'share'),
    'kiro-cli',
    'data.sqlite3'
  )
  if (platform === 'darwin') {
    const appSupportPath = join(home, 'Library', 'Application Support', 'kiro-cli', 'data.sqlite3')
    return appSupportPath === xdgPath ? [appSupportPath] : [appSupportPath, xdgPath]
  }
  return [xdgPath]
}

export function resolveKiroIdeTokenPath(home: string = homedir()): string {
  return join(home, '.aws', 'sso', 'cache', 'kiro-auth-token.json')
}

export function isKiroTokenExpired(expiresAt: string | null, nowMs: number = Date.now()): boolean {
  if (!expiresAt) {
    return false
  }
  const parsed = Date.parse(expiresAt)
  return Number.isFinite(parsed) && parsed <= nowMs
}

export async function readKiroIdeToken(
  tokenPath: string = resolveKiroIdeTokenPath(),
  readText: (path: string) => Promise<string> = (path) => readFile(path, 'utf8')
): Promise<KiroAuthReadResult> {
  let raw: string
  try {
    raw = await readText(tokenPath)
  } catch (error) {
    return isDefinitiveAbsence(error)
      ? { status: 'missing' }
      : { status: 'error', error: 'Unable to read the Kiro IDE login' }
  }
  try {
    const parsed = ideTokenSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) {
      return { status: 'error', error: 'Unable to read the Kiro IDE login' }
    }
    const accessToken = parsed.data.accessToken ?? parsed.data.access_token
    if (!accessToken) {
      return { status: 'missing' }
    }
    return {
      status: 'ok',
      session: {
        accessToken,
        expiresAt: parsed.data.expiresAt ?? parsed.data.expires_at ?? null,
        profileArn: parsed.data.profileArn ?? parsed.data.profile_arn ?? null,
        region: parsed.data.region ?? null,
        source: 'kiro-ide',
        authKind: 'ide'
      }
    }
  } catch {
    return { status: 'error', error: 'Unable to read the Kiro IDE login' }
  }
}

/** Prefer a fresh kiro-cli SQLite login, falling back to Kiro IDE's SSO token cache read-only. */
export async function readKiroAuthSession(
  options: KiroAuthReadOptions = {}
): Promise<KiroAuthReadResult> {
  const nowMs = options.nowMs ?? Date.now()
  const dbPaths = options.dbPaths ?? resolveKiroCliDatabasePaths()
  const readCli = options.readCliCredentials ?? readKiroCliCredentials

  let expiredCliSession: KiroAuthSession | null = null
  let firstCliError: string | null = null

  for (const dbPath of dbPaths) {
    const cliRead = await readCli(dbPath)
    if (cliRead.status === 'ok') {
      const session: KiroAuthSession = {
        ...cliRead.credentials,
        source: 'kiro-cli'
      }
      if (!isKiroTokenExpired(session.expiresAt, nowMs)) {
        return { status: 'ok', session }
      }
      expiredCliSession ??= session
    } else if (cliRead.status === 'error') {
      firstCliError ??= cliRead.error
    }
  }

  const ideRead = await readKiroIdeToken(options.ideTokenPath, options.readIdeFile)
  if (ideRead.status === 'ok' && !isKiroTokenExpired(ideRead.session.expiresAt, nowMs)) {
    return ideRead
  }
  if (expiredCliSession) {
    return { status: 'ok', session: expiredCliSession }
  }
  if (ideRead.status === 'ok') {
    return ideRead
  }
  if (firstCliError) {
    return { status: 'error', error: firstCliError }
  }
  if (ideRead.status === 'error') {
    return ideRead
  }
  return { status: 'missing' }
}
