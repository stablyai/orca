import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readCodexJwtExpiryMs } from '../../../codex-accounts/credentials/codex-auth-identity'
import {
  createAuthFilesystemOperation,
  type SharedAuthFilesystemOperation
} from '../auth-filesystem-operation'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'

export const CODEX_BACKEND_TIMEOUT_MS = 10_000
// Match Codex's proactive refresh rules (codex/codex-rs/login/src/auth/manager.rs:245-246,3740-3758)
// with a 1-minute launch margin so an unselected home's app-server probe never rotates its token.
const LAUNCH_MARGIN_MS = 60 * 1000
const PROACTIVE_EXPIRY_WINDOW_MS = 5 * 60 * 1000 + LAUNCH_MARGIN_MS
const SCHEDULED_REFRESH_INTERVAL_MS = 8 * 24 * 60 * 60 * 1000 - LAUNCH_MARGIN_MS

export type CodexBackendRequest = (url: string, init: RequestInit) => Promise<Response>

type CodexAuthFile = {
  last_refresh?: string | number | null
  tokens?: {
    access_token?: string
    account_id?: string
  }
}

type BackendAuthReadResult =
  | { content: string; error?: never }
  | { content?: never; error: unknown }

const backendAuthReadByPath = new Map<
  string,
  SharedAuthFilesystemOperation<BackendAuthReadResult>
>()

function getBackendAuthRead(
  authPath: string
): SharedAuthFilesystemOperation<BackendAuthReadResult> {
  const existing = backendAuthReadByPath.get(authPath)
  if (existing) {
    return existing
  }
  // Share UNC reads because Node cannot cancel issued filesystem I/O.
  const read = createAuthFilesystemOperation(authPath, () =>
    readFile(authPath, 'utf8').then(
      (content) => ({ content }),
      (error: unknown) => ({ error })
    )
  )
  backendAuthReadByPath.set(authPath, read)
  const clearRead = (): void => {
    if (backendAuthReadByPath.get(authPath) === read) {
      backendAuthReadByPath.delete(authPath)
    }
  }
  void read.result.then(clearRead, clearRead)
  return read
}

async function readBackendAuth(authPath: string, signal: AbortSignal): Promise<string> {
  const result = await getBackendAuthRead(authPath).wait(signal)
  if ('error' in result) {
    throw result.error
  }
  return result.content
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
  const auth = JSON.parse(await readBackendAuth(authPath, signal)) as CodexAuthFile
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
    const auth = JSON.parse(await readBackendAuth(authPath, signal)) as CodexAuthFile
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
