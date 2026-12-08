import { createHash } from 'node:crypto'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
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

export type CopiedSystemDefaultMismatch = {
  email: string
}

const UNAVAILABLE_HOME_RETRY_MS = 60_000
const CHECKED_HOME_TTL_MS = 15 * 60_000

type HomeCheckRecord = { status: 'checked' | 'unavailable'; retryAt: number }

type HomeScanOutcome =
  | { kind: 'match'; email: string }
  | { kind: 'checked' }
  | { kind: 'unavailable' }

type ScanCache = {
  key: string
  match: CopiedSystemDefaultMismatch | null
  homes: Map<string, HomeCheckRecord>
  pendingHomes: Map<string, Promise<HomeScanOutcome>>
}

let scanCache: ScanCache | null = null

function awaitUnlessAborted<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined
): Promise<T | null> {
  if (!signal) {
    return promise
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
  if (!router?.copiedLoginIntoSystemDefault()) {
    return null
  }
  const systemLogin = router.systemDefaultLogin(5_000)
  if (!systemLogin) {
    return null
  }
  const homes = await router.accountHomesAsync()
  if (signal?.aborted || homes.length === 0) {
    return null
  }
  const tokenHash = createHash('sha256')
    .update(systemCredentials.token)
    .update('\0')
    .update(systemCredentials.refreshTokenHash ?? '')
    .digest('hex')
  const sortedHomes = [...homes].sort()
  const key = JSON.stringify([
    tokenHash,
    systemLogin.email.toLowerCase(),
    systemLogin.organizationUuid ?? '',
    sortedHomes
  ])
  if (scanCache?.key !== key) {
    scanCache = { key, match: null, homes: new Map(), pendingHomes: new Map() }
  }
  const cache = scanCache
  if (cache.match) {
    return cache.match
  }
  for (const home of sortedHomes) {
    if (signal?.aborted) {
      return null
    }
    if (cache.match) {
      return cache.match
    }
    const existing = cache.homes.get(home)
    if (existing && existing.retryAt > Date.now()) {
      continue
    }
    let pending = cache.pendingHomes.get(home)
    if (!pending) {
      pending = scanManagedHome(home, router.userHome, systemLogin, systemCredentials).then(
        (outcome) => {
          cache.pendingHomes.delete(home)
          if (outcome.kind === 'match') {
            cache.match = { email: outcome.email }
          } else if (outcome.kind === 'unavailable') {
            cache.homes.set(home, {
              status: 'unavailable',
              retryAt: Date.now() + UNAVAILABLE_HOME_RETRY_MS
            })
          } else {
            cache.homes.set(home, {
              status: 'checked',
              retryAt: Date.now() + CHECKED_HOME_TTL_MS
            })
          }
          return outcome
        },
        () => {
          cache.pendingHomes.delete(home)
          cache.homes.set(home, {
            status: 'unavailable',
            retryAt: Date.now() + UNAVAILABLE_HOME_RETRY_MS
          })
          return { kind: 'unavailable' } as const
        }
      )
      cache.pendingHomes.set(home, pending)
    }
    const outcome = await awaitUnlessAborted(pending, signal)
    if (!outcome || signal?.aborted) {
      return null
    }
    if (outcome.kind === 'match') {
      return { email: outcome.email }
    }
  }
  return cache.match
}
