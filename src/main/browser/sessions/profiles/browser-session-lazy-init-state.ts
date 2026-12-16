import {
  CookieRestoreFailure,
  cookieRestoreFailureCode,
  type BrowserCookieRestoreCode
} from '../../../../shared/browser/cookies/browser-route-cookie-recovery'
import type { Session } from 'electron'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { awaitBrowserSessionProxies } from '../proxy/browser-session-proxy'

// Matches launch-time cookie-restore bound; waitForTabRegistration's 11 s default accounts for 3 s + 5 s extensions.
export const LAZY_SESSION_INIT_BOUND_MS = 3_000

export type RetainedBoundedWait<TWork> = {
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
  cookieRestoreNavWait: RetainedBoundedWait<Promise<void>> | null
  proxyNeedsRetry: boolean
  pendingProxy: Promise<boolean> | null
  proxyNavWait: RetainedBoundedWait<Promise<boolean>> | null
}

type BoundedOutcome<T> =
  | { status: 'resolved'; value: T }
  | { status: 'rejected'; error: unknown }
  | { status: 'timeout' }

import type { SessionCookieSnapshotUnreadReason } from '../../cookies/session-restore/browser-session-cookie-snapshot-file'

export const COOKIE_RESTORE_UNREAD_ERROR = 'browser_session_cookie_restore_unread'
export const COOKIE_RESTORE_INCOMPLETE_ERROR = 'browser_session_cookie_restore_incomplete'

export function formatCookieRestoreUnreadError(
  reason: SessionCookieSnapshotUnreadReason | null
): BrowserCookieRestoreCode {
  return reason ? `${COOKIE_RESTORE_UNREAD_ERROR}:${reason}` : COOKIE_RESTORE_UNREAD_ERROR
}

export function isCookieRestoreRecoverableByClearError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  return (
    error.message === COOKIE_RESTORE_UNREAD_ERROR ||
    error.message.startsWith(`${COOKIE_RESTORE_UNREAD_ERROR}:`) ||
    cookieRestoreFailureCode(error) === COOKIE_RESTORE_INCOMPLETE_ERROR
  )
}

export function createPartitionInitState(
  deferred: boolean,
  session: Session | null = null
): PartitionInitState {
  return {
    deferred,
    session,
    cookieRestore: null,
    cookieRestoreSettled: false,
    cookieRestoreNeedsRetry: false,
    cookieRestoreNavWait: null,
    proxyNeedsRetry: false,
    pendingProxy: null,
    proxyNavWait: null
  }
}

function withBoundedOutcome<T>(promise: Promise<T>, timeoutMs: number): Promise<BoundedOutcome<T>> {
  return withTimeout<BoundedOutcome<T>>(
    promise.then(
      (value) => ({ status: 'resolved', value }) as const,
      (error: unknown) => ({ status: 'rejected', error }) as const
    ),
    timeoutMs,
    { status: 'timeout' }
  )
}

export async function awaitBoundedCookieRestoreOrThrow(promise: Promise<void>): Promise<void> {
  const outcome = await withBoundedOutcome(promise, LAZY_SESSION_INIT_BOUND_MS)
  if (outcome.status === 'timeout') {
    throw new Error('browser_session_cookie_restore_timeout')
  }
  if (outcome.status === 'rejected') {
    throw outcome.error instanceof Error
      ? outcome.error
      : new Error('browser_session_cookie_restore_failed')
  }
}

export async function awaitBoundedProxyOrThrow(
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
}): Promise<void> {
  const { profile, state, isCurrentState, isCurrentProfile } = args
  state.cookieRestoreNeedsRetry = false
  state.cookieRestoreSettled = false
  state.cookieRestoreNavWait = null
  const run = (async () => {
    const [{ restoreBrowserSessionCookies }, saveNow] = await Promise.all([
      import('../../cookies/session-restore/browser-session-cookie-restore'),
      import('../../cookies/session-restore/browser-session-cookie-save-now')
    ])
    if (!isCurrentState() || !isCurrentProfile()) {
      throw new Error('browser_profile_deleted')
    }
    await restoreBrowserSessionCookies([profile])
    const detail = saveNow.readSessionCookieRestoreDetail(profile.partition)
    if (detail.outcome === 'unread') {
      throw new CookieRestoreFailure(
        formatCookieRestoreUnreadError(detail.unreadReason),
        detail.recoveryId
      )
    }
    if (detail.outcome === 'incomplete') {
      throw new CookieRestoreFailure(COOKIE_RESTORE_INCOMPLETE_ERROR, detail.recoveryId)
    }
    if (detail.outcome === 'aborted') {
      throw new Error('browser_session_cookie_restore_aborted')
    }
  })()
  state.cookieRestore = run
  // Track completion and clear rejected restore promises so later callers can recover.
  void run.then(
    () => {
      if (isCurrentState() && state.cookieRestore === run) {
        state.cookieRestoreSettled = true
        if (state.cookieRestoreNavWait?.work === run) {
          state.cookieRestoreNavWait = null
        }
      }
    },
    () => {
      if (isCurrentState() && state.cookieRestore === run) {
        state.cookieRestore = null
        state.cookieRestoreSettled = false
        if (state.cookieRestoreNavWait?.work === run) {
          state.cookieRestoreNavWait = null
        }
        if (isCurrentProfile()) {
          state.cookieRestoreNeedsRetry = true
        }
      }
    }
  )
  return run
}

export function createRetainedBoundedWait<TWork>(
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
