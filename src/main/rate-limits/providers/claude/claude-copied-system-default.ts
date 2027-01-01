import { createHash } from 'node:crypto'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import {
  claudeStateFileAsync,
  isSameClaudeLogin,
  readClaudeFolderLoginAsync,
  type ClaudeFolderLogin
} from '../../../claude-accounts/sign-in/claude-account-folder'
import {
  readClaudeOAuthCredentials,
  type ClaudeOAuthCredentialReadResult
} from './claude-oauth-credentials'

type CopiedSystemDefaultMismatch = {
  email: string
}

const UNAVAILABLE_HOME_RETRY_MS = 60_000

type HomeCheckRecord = { status: 'checked' } | { status: 'unavailable'; retryAt: number }

type HomeScanOutcome =
  | { kind: 'match'; email: string }
  | { kind: 'checked' }
  | { kind: 'unavailable' }

type ScanCache = {
  router: ClaudeProfileRouter
  key: string
  match: { email: string; home: string } | null
  homes: Map<string, HomeCheckRecord>
  pendingHomes: Map<string, Promise<HomeScanOutcome>>
}

let scanCache: ScanCache | null = null

function awaitUnlessAborted<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined
): Promise<T | null> {
  if (!signal) {
    return promise.catch(() => null)
  }
  if (signal.aborted) {
    return Promise.resolve(null)
  }
  return new Promise<T | null>((resolve) => {
    const onAbort = (): void => resolve(null)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve(null)
      }
    )
  })
}

async function scanManagedHome(
  home: string,
  userHome: string,
  systemLogin: ClaudeFolderLogin,
  systemCredentials: Pick<ClaudeOAuthCredentialReadResult, 'token' | 'refreshTokenHash'>
): Promise<HomeScanOutcome> {
  const stateFile = await claudeStateFileAsync(home, userHome)
  const managedLogin = await readClaudeFolderLoginAsync(stateFile)
  if (!managedLogin) {
    return { kind: 'unavailable' }
  }
  if (isSameClaudeLogin(managedLogin, systemLogin)) {
    // Signing into another account in this home mints fresh OAuth tokens; safe to cache for this tokenHash.
    return { kind: 'checked' }
  }
  const managedCredentials = await readClaudeOAuthCredentials({
    credentialsFileConfigDir: home,
    keychainConfigDir: home,
    unsuffixedKeychainFallback: false
  })
  if (managedCredentials.unavailable) {
    return { kind: 'unavailable' }
  }
  const sameAccessToken = Boolean(
    managedCredentials.token && managedCredentials.token === systemCredentials.token
  )
  const sameRefreshToken = Boolean(
    systemCredentials.refreshTokenHash &&
    managedCredentials.refreshTokenHash === systemCredentials.refreshTokenHash
  )
  if (sameAccessToken || sameRefreshToken) {
    return { kind: 'match', email: managedLogin.email }
  }
  return { kind: 'checked' }
}

/** What earlier scans found for this exact login and token; another one starts over. */
function scanCacheFor(
  router: ClaudeProfileRouter,
  systemLogin: ClaudeFolderLogin,
  token: string,
  refreshTokenHash: string | undefined
): ScanCache {
  const tokenHash = createHash('sha256')
    .update(token)
    .update('\0')
    .update(refreshTokenHash ?? '')
    .digest('hex')
  const key = JSON.stringify([
    tokenHash,
    systemLogin.email.toLowerCase(),
    systemLogin.organizationUuid ?? ''
  ])
  if (scanCache?.router !== router || scanCache.key !== key) {
    scanCache = { router, key, match: null, homes: new Map(), pendingHomes: new Map() }
  }
  return scanCache
}

function isSettledHome(cache: ScanCache, home: string): boolean {
  const existing = cache.homes.get(home)
  return existing !== undefined && (existing.status === 'checked' || existing.retryAt > Date.now())
}

/** Joins the scan already running for `home`, or starts one that records its outcome. */
function pendingHomeScan(
  cache: ScanCache,
  home: string,
  systemLogin: ClaudeFolderLogin,
  systemCredentials: Pick<ClaudeOAuthCredentialReadResult, 'token' | 'refreshTokenHash'>
): Promise<HomeScanOutcome> {
  const running = cache.pendingHomes.get(home)
  if (running) {
    return running
  }
  const retryLater = (): void => {
    cache.homes.set(home, {
      status: 'unavailable',
      retryAt: Date.now() + UNAVAILABLE_HOME_RETRY_MS
    })
  }
  const pending = scanManagedHome(home, cache.router.userHome, systemLogin, systemCredentials).then(
    (outcome) => {
      cache.pendingHomes.delete(home)
      if (outcome.kind === 'match') {
        cache.match = { email: outcome.email, home }
      } else if (outcome.kind === 'unavailable') {
        retryLater()
      } else {
        cache.homes.set(home, { status: 'checked' })
      }
      return outcome
    },
    () => {
      cache.pendingHomes.delete(home)
      retryLater()
      return { kind: 'unavailable' } as const
    }
  )
  cache.pendingHomes.set(home, pending)
  return pending
}

/**
 * Legacy copy-based switching could leave a managed account's token inside System default while
 * `.claude.json` still names another email. Detect exact token duplication locally (zero HTTP calls).
 */
export async function findCopiedSystemDefaultMismatch(
  systemCredentials: Pick<ClaudeOAuthCredentialReadResult, 'token' | 'refreshTokenHash'>,
  signal?: AbortSignal
): Promise<CopiedSystemDefaultMismatch | null> {
  if (!systemCredentials.token || signal?.aborted) {
    return null
  }
  const router = getClaudeProfileRouter()
  if (!router) {
    return null
  }
  const copiedIntoSystemDefault = await awaitUnlessAborted(
    router.copiedLoginIntoSystemDefaultAsync(),
    signal
  )
  if (!copiedIntoSystemDefault || signal?.aborted) {
    return null
  }
  const systemLogin = await awaitUnlessAborted(router.systemDefaultLoginAsync(), signal)
  if (!systemLogin || signal?.aborted) {
    return null
  }
  const homes = await awaitUnlessAborted(router.accountHomesAsync(), signal)
  if (!homes || signal?.aborted || homes.length === 0) {
    return null
  }
  const cache = scanCacheFor(
    router,
    systemLogin,
    systemCredentials.token,
    systemCredentials.refreshTokenHash
  )
  const homeSet = new Set(homes)
  for (const cachedHome of cache.homes.keys()) {
    if (!homeSet.has(cachedHome)) {
      cache.homes.delete(cachedHome)
    }
  }
  const currentMatch = (): CopiedSystemDefaultMismatch | null =>
    cache.match ? { email: cache.match.email } : null
  if (cache.match) {
    if (homeSet.has(cache.match.home)) {
      return { email: cache.match.email }
    }
    cache.match = null
  }
  for (const home of homes) {
    if (signal?.aborted) {
      return null
    }
    const matched = currentMatch()
    if (matched) {
      return matched
    }
    if (isSettledHome(cache, home)) {
      continue
    }
    const pending = pendingHomeScan(cache, home, systemLogin, systemCredentials)
    const outcome = await awaitUnlessAborted(pending, signal)
    if (!outcome || signal?.aborted) {
      return null
    }
    if (outcome.kind === 'match') {
      return { email: outcome.email }
    }
  }
  return currentMatch()
}
