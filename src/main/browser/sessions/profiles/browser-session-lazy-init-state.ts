import type { Session } from 'electron'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import type { SessionCookieSnapshotUnreadReason } from '../../cookies/session-restore/browser-session-cookie-snapshot-file'
import { awaitBrowserSessionProxies } from '../proxy/browser-session-proxy'
import type {
  BrowserSessionLazyInitializer,
  EnsureBrowserSessionInitOptions
} from './browser-session-lazy-init'

// Matches launch-time cookie-restore bound; waitForTabRegistration's 11 s default accounts for 3 s + 5 s extensions.
export const LAZY_SESSION_INIT_BOUND_MS = 3_000

type RetainedBoundedWait<TWork> = {
  work: TWork
  wait: Promise<void>
  settled: boolean
}

export type PartitionInitState = {
  deferred: boolean
  session: Session | null
  cookieRestore: Promise<void> | null
  cookieRestoreSettled: boolean
  cookieRestoreNeedsRetry: boolean
  retryMissingCookies: boolean
  unreadKeychainReason: SessionCookieSnapshotUnreadReason | null
  cookieRestoreNavWait: RetainedBoundedWait<Promise<void>> | null
  proxyNeedsRetry: boolean
  pendingProxy: Promise<boolean> | null
  proxyNavWait: RetainedBoundedWait<Promise<boolean>> | null
}

type BoundedOutcome<T> =
  | { status: 'resolved'; value: T }
  | { status: 'rejected'; error: unknown }
  | { status: 'timeout' }

const COOKIE_RESTORE_UNREAD_ERROR = 'browser_session_cookie_restore_unread'
const COOKIE_RESTORE_INCOMPLETE_ERROR = 'browser_session_cookie_restore_incomplete'

export const formatCookieRestoreUnreadError = (
  reason: SessionCookieSnapshotUnreadReason | null
): string => (reason ? `${COOKIE_RESTORE_UNREAD_ERROR}:${reason}` : COOKIE_RESTORE_UNREAD_ERROR)

export const isCookieRestoreRecoverableByClearError = (error: unknown): boolean =>
  error instanceof Error &&
  (error.message === COOKIE_RESTORE_UNREAD_ERROR ||
    error.message.startsWith(`${COOKIE_RESTORE_UNREAD_ERROR}:`) ||
    error.message === COOKIE_RESTORE_INCOMPLETE_ERROR)

export const createPartitionInitState = (
  deferred: boolean,
  session: Session | null = null
): PartitionInitState => ({
  deferred,
  session,
  cookieRestore: null,
  cookieRestoreSettled: false,
  cookieRestoreNeedsRetry: false,
  retryMissingCookies: false,
  unreadKeychainReason: null,
  cookieRestoreNavWait: null,
  proxyNeedsRetry: false,
  pendingProxy: null,
  proxyNavWait: null
})

const withBoundedOutcome = <T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<BoundedOutcome<T>> =>
  withTimeout<BoundedOutcome<T>>(
    promise.then(
      (value) => ({ status: 'resolved', value }) as const,
      (error: unknown) => ({ status: 'rejected', error }) as const
    ),
    timeoutMs,
    { status: 'timeout' }
  )

export class CookieClearInProgress extends Error {
  constructor(readonly cleared: Promise<void>) {
    super('browser_session_cookie_clear_in_progress')
  }
}

export class CookieRestoreTimeout extends Error {
  constructor(readonly restore: Promise<void>) {
    super('browser_session_cookie_restore_timeout')
  }
}

/** Retry only the missing identities once, including a restore that outlived the navigation wait. */
export function retryPartialCookieRestore(
  init: BrowserSessionLazyInitializer,
  partition: string,
  ready: Promise<void>,
  options?: EnsureBrowserSessionInitOptions
): Promise<void> {
  const rethrowRestoreError = (error: unknown): never => {
    const clearing = init.pendingCookieClear(partition)
    if (clearing && isCookieRestoreRecoverableByClearError(error)) {
      throw new CookieClearInProgress(clearing)
    }
    throw error
  }
  const recover = (error: unknown, request?: EnsureBrowserSessionInitOptions): Promise<void> => {
    if (error instanceof Error && error.message === COOKIE_RESTORE_INCOMPLETE_ERROR) {
      return init.ensureInitialized(partition, request).catch(rethrowRestoreError)
    }
    return rethrowRestoreError(error)
  }
  return ready.catch((error: unknown) => {
    if (error instanceof CookieRestoreTimeout) {
      const restore = error.restore
        .catch((cause: unknown) => recover(cause, { readiness: 'cookies' }))
        .catch((cause: unknown) => {
          // The pending marker will recheck readiness on its next prepare.
          if (cause instanceof CookieClearInProgress) {
            return cause.cleared
          }
          throw cause
        })
      // Startup callers can log the timeout without waiting for its continuation.
      void restore.catch(() => {})
      throw new CookieRestoreTimeout(restore)
    }
    return recover(error, options)
  })
}

async function awaitBoundedCookieRestoreOrThrow(promise: Promise<void>): Promise<void> {
  const outcome = await withBoundedOutcome(promise, LAZY_SESSION_INIT_BOUND_MS)
  if (outcome.status === 'timeout') {
    throw new CookieRestoreTimeout(promise)
  }
  if (outcome.status === 'rejected') {
    throw outcome.error instanceof Error
      ? outcome.error
      : new Error('browser_session_cookie_restore_failed')
  }
}

async function awaitBoundedProxyOrThrow(
  work: Promise<boolean>,
  partition: string,
  onFailed: () => void
): Promise<void> {
  const outcome = await withBoundedOutcome(work, LAZY_SESSION_INIT_BOUND_MS)
  if (outcome.status === 'timeout') {
    onFailed()
    console.warn(
      '[proxy] Timed out applying network proxy settings to browser partition',
      partition
    )
    throw new Error('browser_session_proxy_timeout')
  }
  if (outcome.status === 'rejected' || !outcome.value) {
    onFailed()
    throw new Error('browser_session_proxy_failed')
  }
}

export function startPartitionCookieRestore(args: {
  profile: BrowserSessionProfile
  state: PartitionInitState
  isCurrentState: () => boolean
  isCurrentProfile: () => boolean
  allowUnreadKeychain: boolean
}): Promise<void> {
  const { profile, state, isCurrentState, isCurrentProfile, allowUnreadKeychain } = args
  state.cookieRestoreNeedsRetry = false
  state.cookieRestoreSettled = false
  state.unreadKeychainReason = null
  state.cookieRestoreNavWait = null
  const run = (async () => {
    const [{ restoreBrowserSessionCookies }, saveNow] = await Promise.all([
      import('../../cookies/session-restore/browser-session-cookie-restore'),
      import('../../cookies/session-restore/browser-session-cookie-save-now')
    ])
    if (!isCurrentState() || !isCurrentProfile()) {
      throw new Error('browser_profile_deleted')
    }
    const retryMissing = state.retryMissingCookies
    // A clear or repair import may have resolved every missing cookie before this retry.
    if (
      retryMissing &&
      saveNow.readSessionCookieRestoreDetail(profile.partition).outcome === 'complete'
    ) {
      return
    }
    await restoreBrowserSessionCookies([profile])
    if (!isCurrentState() || !isCurrentProfile()) {
      throw new Error('browser_profile_deleted')
    }
    const detail = saveNow.readSessionCookieRestoreDetail(profile.partition)
    if (detail.outcome === 'unread') {
      const { unreadReason } = detail
      if (
        allowUnreadKeychain &&
        (unreadReason === 'keychain_locked' || unreadReason === 'keychain_unavailable')
      ) {
        state.unreadKeychainReason = unreadReason
        console.warn(
          `[browser-session-cookies] Continuing without saved cookies for ${profile.id} (${unreadReason}); sealed snapshot preserved`
        )
        return
      }
      throw new Error(formatCookieRestoreUnreadError(unreadReason))
    }
    // The tracker retains any still-rejected cookies without fencing the rest of the jar.
    if (detail.outcome === 'incomplete' && !retryMissing) {
      state.retryMissingCookies = true
      throw new Error(COOKIE_RESTORE_INCOMPLETE_ERROR)
    }
    if (detail.outcome === 'aborted') {
      throw new Error('browser_session_cookie_restore_aborted')
    }
  })()
  state.cookieRestore = run
  // Track completion and clear rejected restore promises so later callers can recover.
  const finish = (settled: boolean): void => {
    if (!isCurrentState() || state.cookieRestore !== run) {
      return
    }
    state.cookieRestoreSettled = settled
    if (state.cookieRestoreNavWait?.work === run) {
      state.cookieRestoreNavWait = null
    }
    if (!settled) {
      state.cookieRestore = null
      if (isCurrentProfile()) {
        state.cookieRestoreNeedsRetry = true
      }
    }
  }
  void run.then(
    () => finish(true),
    () => finish(false)
  )
  return run
}

function createRetainedBoundedWait<TWork>(
  work: TWork,
  buildWait: () => Promise<void>
): RetainedBoundedWait<TWork> {
  const entry: RetainedBoundedWait<TWork> = {
    work,
    settled: false,
    wait: Promise.resolve()
  }
  entry.wait = buildWait().finally(() => {
    entry.settled = true
  })
  void entry.wait.catch(() => {})
  return entry
}

export function awaitRetainedCookieNavWait(
  state: PartitionInitState,
  run: Promise<void>,
  retryWait: boolean
): Promise<void> {
  const existing = state.cookieRestoreNavWait
  if (existing && existing.work === run && (!retryWait || !existing.settled)) {
    return existing.wait
  }
  const entry = createRetainedBoundedWait(run, () => awaitBoundedCookieRestoreOrThrow(run))
  state.cookieRestoreNavWait = entry
  return entry.wait
}

export function awaitOrRetryPartitionProxy(args: {
  profile: BrowserSessionProfile
  state: PartitionInitState
  isCurrentState: () => boolean
  isCurrentProfile: () => boolean
  retryWait?: boolean
}): Promise<void> {
  const { profile, state, isCurrentState, isCurrentProfile, retryWait } = args
  let work = state.pendingProxy
  if (!work) {
    state.proxyNavWait = null
    const attempt = awaitBrowserSessionProxies([profile]).then(
      () => {
        if (isCurrentState()) {
          state.proxyNeedsRetry = false
        }
        return true
      },
      () => {
        console.warn('[proxy] Failed to apply network proxy settings to browser sessions')
        if (isCurrentState() && isCurrentProfile()) {
          state.proxyNeedsRetry = true
        }
        return false
      }
    )
    const tracked = attempt.finally(() => {
      if (isCurrentState() && state.pendingProxy === tracked) {
        state.pendingProxy = null
        if (state.proxyNavWait?.work === tracked) {
          state.proxyNavWait = null
        }
      }
    })
    state.pendingProxy = tracked
    work = tracked
  }
  const existing = state.proxyNavWait
  if (existing && existing.work === work && (!retryWait || !existing.settled)) {
    return existing.wait
  }
  const entry = createRetainedBoundedWait(work, () =>
    awaitBoundedProxyOrThrow(work, profile.partition, () => {
      if (isCurrentState() && isCurrentProfile()) {
        state.proxyNeedsRetry = true
      }
    })
  )
  state.proxyNavWait = entry
  return entry.wait
}
