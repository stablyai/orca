import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseJsonWithoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import { requestClaudeOAuthEndpoint, type ClaudeUsageAccount } from './claude-oauth-usage-request'

// Claude Code's own OAuth client and token endpoint, as its CLI sends them.
const CLAUDE_OAUTH_TOKEN_URL = 'https://platform.claude.com/v1/oauth/token'
const CLAUDE_OAUTH_CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e'
// The lock Claude Code takes around its own refresh, so the two never rotate one token at once.
const CLAUDE_REFRESH_LOCK = '.oauth_refresh.lock'
// Bounds the wait for the response headers. Once they arrive the body is read to the end, so a
// rotated refresh token is never dropped half way.
const REFRESH_TIMEOUT_MS = 15_000
const REFRESH_CEILING_MS = 120_000

/** `rejected`: the server refused the stored refresh token, so the login itself has expired. */
export type ClaudeOAuthRefreshOutcome =
  | 'refreshed'
  | 'rejected'
  | 'in-use'
  | 'locked'
  | 'not-needed'
  | 'failed'

type StoredOAuth = Record<string, unknown> & {
  accessToken?: unknown
  refreshToken?: unknown
  expiresAt?: unknown
}

/** A live `claude` registers itself in its folder's `sessions/<pid>.json`; it refreshes its own
 *  login, and a refresh here would rotate the token out from under it. */
async function claudeRunsInFolder(configDir: string): Promise<boolean> {
  const entries = await readdir(path.join(configDir, 'sessions')).catch(() => [])
  return entries.some((entry) => {
    const pid = /^(\d+)\.json$/.exec(entry)?.[1]
    if (!pid) {
      return false
    }
    try {
      process.kill(Number(pid), 0)
      return true
    } catch (error) {
      // EPERM: alive, owned by someone else.
      return isRecord(error) && error.code === 'EPERM'
    }
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function readStoredOAuth(
  raw: string
): { file: Record<string, unknown>; oauth: StoredOAuth } | null {
  const file = parseJsonWithoutByteOrderMark(raw)
  return isRecord(file) && isRecord(file.claudeAiOauth) ? { file, oauth: file.claudeAiOauth } : null
}

type RefreshedTokens = { accessToken: string; refreshToken?: string; expiresInSeconds: number }

/** `rejected` only when the server explicitly refuses the refresh token; every other failure
 *  (rate limit, outage, bad body) is `failed` so a retry can succeed and the login is kept. */
async function requestRefreshedTokens(
  refreshToken: string,
  account: ClaudeUsageAccount | undefined
): Promise<RefreshedTokens | 'rejected' | 'failed'> {
  // The caller's abort signal is deliberately not passed on: once sent, the rotated token must be
  // read and saved even if the caller stopped waiting.
  const headersDeadline = new AbortController()
  const timer = setTimeout(() => headersDeadline.abort(), REFRESH_TIMEOUT_MS)
  let response: Response
  try {
    response = await requestClaudeOAuthEndpoint(
      CLAUDE_OAUTH_TOKEN_URL,
      '',
      {
        method: 'POST',
        bare: true,
        timeoutMs: REFRESH_CEILING_MS,
        body: JSON.stringify({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: CLAUDE_OAUTH_CLIENT_ID
        })
      },
      headersDeadline.signal,
      account
    )
  } finally {
    clearTimeout(timer)
  }
  if (response.status === 400 || response.status === 401) {
    return 'rejected'
  }
  if (!response.ok) {
    return 'failed'
  }
  const body: unknown = await response.json()
  if (!isRecord(body)) {
    return 'failed'
  }
  const { access_token, refresh_token, expires_in } = body
  if (typeof access_token !== 'string' || !access_token || typeof expires_in !== 'number') {
    return 'failed'
  }
  return {
    accessToken: access_token,
    ...(typeof refresh_token === 'string' && refresh_token ? { refreshToken: refresh_token } : {}),
    expiresInSeconds: expires_in
  }
}

/**
 * Renews an idle managed account's lapsed Claude login so its usage can be read without waiting
 * for Claude to run there. Only while no Claude runs in the folder, under Claude's own refresh
 * lock, re-reading the file under it, and writing it back whole in Claude's format. Any other
 * outcome leaves the file untouched and the caller shows the expired login as before.
 */
export async function refreshIdleClaudeLogin(
  configDir: string,
  signal?: AbortSignal,
  proxyAccount?: ClaudeUsageAccount
): Promise<ClaudeOAuthRefreshOutcome> {
  if (await claudeRunsInFolder(configDir)) {
    return 'in-use'
  }
  const lock = path.join(configDir, CLAUDE_REFRESH_LOCK)
  try {
    await mkdir(lock)
  } catch {
    return 'locked'
  }
  const credentialsPath = path.join(configDir, '.credentials.json')
  try {
    const stored = readStoredOAuth(await readFile(credentialsPath, 'utf8'))
    const { oauth } = stored ?? {}
    if (!stored || !oauth || typeof oauth.refreshToken !== 'string' || !oauth.refreshToken) {
      return 'failed'
    }
    // Claude may have renewed it between the caller's read and this lock.
    if (typeof oauth.expiresAt === 'number' && oauth.expiresAt > Date.now()) {
      return 'not-needed'
    }
    // Checked again under the lock: a Claude that started meanwhile owns the login now.
    if (await claudeRunsInFolder(configDir)) {
      return 'in-use'
    }
    // A caller that has already given up must not start a rotation it will not wait for.
    if (signal?.aborted) {
      return 'failed'
    }
    const tokens = await requestRefreshedTokens(oauth.refreshToken, proxyAccount)
    if (tokens === 'rejected' || tokens === 'failed') {
      return tokens
    }
    const next = {
      ...stored.file,
      claudeAiOauth: {
        ...oauth,
        accessToken: tokens.accessToken,
        ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
        expiresAt: Date.now() + tokens.expiresInSeconds * 1000
      }
    }
    const temporary = `${credentialsPath}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, JSON.stringify(next), { mode: 0o600 })
      await rename(temporary, credentialsPath)
    } catch (error) {
      await rm(temporary, { force: true })
      throw error
    }
    return 'refreshed'
  } catch (error) {
    console.warn('[rate-limits] Could not renew an idle Claude login:', error)
    return 'failed'
  } finally {
    await rm(lock, { recursive: true, force: true })
  }
}
