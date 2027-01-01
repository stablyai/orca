import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readNodeFileWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { readCodexJwtExpiryMs } from '../../../codex-accounts/credentials/codex-auth-identity'
import { isCodexSubscriptionAuth } from '../../../codex-accounts/credentials/codex-account-identity'
import {
  createAuthFilesystemOperation,
  type SharedAuthFilesystemOperation
} from '../auth-filesystem-operation'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'

export const CODEX_BACKEND_TIMEOUT_MS = 10_000
const MAX_CONFIG_BYTES = 256 * 1024

// Match Codex's proactive refresh rules (codex/codex-rs/login/src/auth/manager.rs:245-246,3740-3758)
// with a 1-minute launch margin so an unselected home's app-server probe never rotates its token.
const LAUNCH_MARGIN_MS = 60 * 1000
const PROACTIVE_EXPIRY_WINDOW_MS = 5 * 60 * 1000 + LAUNCH_MARGIN_MS
const SCHEDULED_REFRESH_INTERVAL_MS = 8 * 24 * 60 * 60 * 1000 - LAUNCH_MARGIN_MS

export type CodexBackendRequest = (url: string, init: RequestInit) => Promise<Response>

type CodexAuthFile = {
  OPENAI_API_KEY?: string | null
  last_refresh?: string | number | null
  tokens?: {
    access_token?: string
    refresh_token?: string
    account_id?: string
  }
}

type BackendFileReadResult =
  | { content: string; error?: never }
  | { content?: never; error: unknown }

const backendFileReadByPath = new Map<
  string,
  SharedAuthFilesystemOperation<BackendFileReadResult>
>()

function getBackendFileRead(
  path: string,
  readText: (path: string) => Promise<string>
): SharedAuthFilesystemOperation<BackendFileReadResult> {
  const existing = backendFileReadByPath.get(path)
  if (existing) {
    return existing
  }
  // Share UNC reads because Node cannot cancel issued filesystem I/O.
  const read = createAuthFilesystemOperation(path, () =>
    readText(path).then(
      (content) => ({ content }),
      (error: unknown) => ({ error })
    )
  )
  backendFileReadByPath.set(path, read)
  const clearRead = (): void => {
    if (backendFileReadByPath.get(path) === read) {
      backendFileReadByPath.delete(path)
    }
  }
  void read.result.then(clearRead, clearRead)
  return read
}

export async function readCodexBackendFile(
  path: string,
  signal: AbortSignal,
  readText = (file: string) => readFile(file, 'utf8')
): Promise<string> {
  const result = await getBackendFileRead(path, readText).wait(signal)
  if ('error' in result) {
    throw result.error
  }
  return result.content
}

export function readCodexConfigText(path: string, signal: AbortSignal): Promise<string> {
  return readCodexBackendFile(path, signal, async (file) => {
    const { buffer } = await readNodeFileWithinLimit(file, MAX_CONFIG_BYTES, {
      regularFileOnly: true
    })
    return buffer.toString('utf8')
  })
}

export function getCodexHomePath(codexHomePath?: string | null): string {
  return codexHomePath ?? process.env.CODEX_HOME ?? join(homedir(), '.codex')
}

export type CodexBackendTokens = { accessToken: string; accountId: string | null }

/** The ChatGPT tokens in a home's auth.json; null for an API-key or other login without an access token. */
export async function readCodexBackendTokens(
  options: CodexRateLimitFetchOptions | { codexHomePath?: string | null } | undefined,
  signal: AbortSignal
): Promise<CodexBackendTokens | null> {
  const authPath = join(getCodexHomePath(options?.codexHomePath), 'auth.json')
  const auth: CodexAuthFile = JSON.parse(await readCodexBackendFile(authPath, signal))
  if (!isCodexSubscriptionAuth(auth)) {
    return null
  }
  const accessToken = auth.tokens?.access_token
  return accessToken ? { accessToken, accountId: auth.tokens?.account_id ?? null } : null
}

export function codexBackendAuthHeaders(tokens: CodexBackendTokens): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${tokens.accessToken}`,
    'User-Agent': 'Orca',
    'OpenAI-Beta': 'codex-1',
    originator: 'orca'
  }
  if (tokens.accountId) {
    headers['ChatGPT-Account-Id'] = tokens.accountId
  }
  return headers
}

function parseLastRefreshMs(value: string | number | null | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 10_000_000_000 ? value * 1000 : value
  }
  if (typeof value !== 'string' || !value.trim()) {
    return null
  }
  const parsed = Date.parse(value.trim())
  return Number.isFinite(parsed) ? parsed : null
}

/** True when auth.json has a fresh ChatGPT token that app-server can read without proactively refreshing. */
export async function isCodexAuthFreshForAppServer(
  options: CodexRateLimitFetchOptions | undefined,
  outerSignal?: AbortSignal
): Promise<boolean> {
  if (outerSignal?.aborted) {
    return false
  }
  const timeout = AbortSignal.timeout(5_000)
  const signal = outerSignal ? AbortSignal.any([outerSignal, timeout]) : timeout
  try {
    const authPath = join(getCodexHomePath(options?.codexHomePath), 'auth.json')
    const auth: CodexAuthFile = JSON.parse(await readCodexBackendFile(authPath, signal))
    const accessToken = auth.tokens?.access_token
    if (typeof accessToken !== 'string' || !accessToken) {
      return false
    }
    const now = Date.now()
    const expiresAtMs = readCodexJwtExpiryMs(accessToken)
    if (expiresAtMs === null || expiresAtMs <= now + PROACTIVE_EXPIRY_WINDOW_MS) {
      return false
    }
    const lastRefreshMs = parseLastRefreshMs(auth.last_refresh)
    if (lastRefreshMs !== null && lastRefreshMs <= now - SCHEDULED_REFRESH_INTERVAL_MS) {
      return false
    }
    return true
  } catch {
    return false
  }
}

/** The login stored in a home's auth.json, ignoring rewrites of other fields; null for a keyring or unreadable login. */
export async function readCodexStoredLogin(
  codexHomePath: string | null | undefined,
  outerSignal?: AbortSignal
): Promise<string | null> {
  const timeout = AbortSignal.timeout(5_000)
  const signal = outerSignal ? AbortSignal.any([outerSignal, timeout]) : timeout
  try {
    const authPath = join(getCodexHomePath(codexHomePath), 'auth.json')
    const auth: CodexAuthFile = JSON.parse(await readCodexBackendFile(authPath, signal))
    const login = [
      auth.tokens?.access_token,
      auth.tokens?.refresh_token,
      auth.tokens?.account_id,
      auth.OPENAI_API_KEY
    ]
    return login.some(Boolean) ? JSON.stringify(login) : null
  } catch {
    return null
  }
}

export async function getCodexBackendAuthHeaders(
  options: CodexRateLimitFetchOptions | { codexHomePath?: string | null } | undefined,
  signal: AbortSignal
): Promise<Record<string, string> | null> {
  if (signal.aborted) {
    return null
  }
  const tokens = await readCodexBackendTokens(options, signal)
  return tokens ? codexBackendAuthHeaders(tokens) : null
}
