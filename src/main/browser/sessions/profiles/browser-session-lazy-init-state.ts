import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { awaitBrowserSessionProxies } from '../proxy/browser-session-proxy'

// Matches launch-time cookie-restore bound; waitForTabRegistration's 11 s default accounts for 3 s + 5 s extensions.
export const LAZY_SESSION_INIT_BOUND_MS = 3_000

export type PartitionInitState = {
  deferred: boolean
  cookieRestore: Promise<void> | null
  cookieRestoreSettled: boolean
  cookieRestoreNeedsRetry: boolean
  cookieRestoreNavWait: Promise<void> | null
  proxyNeedsRetry: boolean
  pendingProxy: Promise<boolean> | null
  proxyNavWait: Promise<void> | null
}

type BoundedOutcome<T> =
  | { status: 'resolved'; value: T }
  | { status: 'rejected'; error: unknown }
  | { status: 'timeout' }

export function createPartitionInitState(deferred: boolean): PartitionInitState {
  return {
    deferred,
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
  onTimedOut: () => void
): Promise<void> {
  const outcome = await withBoundedOutcome(work, LAZY_SESSION_INIT_BOUND_MS)
  if (outcome.status === 'timeout') {
    onTimedOut()
    console.warn(
      '[proxy] Timed out applying network proxy settings to browser partition',
      partition
    )
    throw new Error('browser_session_proxy_timeout')
  }
  if (outcome.status === 'rejected' || !outcome.value) {
    onTimedOut()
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
  const run = (async () => {
    const { restoreBrowserSessionCookies } =
      await import('../../cookies/session-restore/browser-session-cookie-restore')
    if (!isCurrentState() || !isCurrentProfile()) {
      throw new Error('browser_profile_deleted')
    }
    await restoreBrowserSessionCookies([profile])
  })()
  state.cookieRestore = run
  // Track completion and clear rejected restore promises so later callers can recover.
  void run.then(
    () => {
      if (isCurrentState() && state.cookieRestore === run) {
        state.cookieRestoreSettled = true
      }
    },
    () => {
      if (isCurrentState() && state.cookieRestore === run) {
        state.cookieRestore = null
        state.cookieRestoreSettled = false
        if (isCurrentProfile()) {
          state.cookieRestoreNeedsRetry = true
        }
      }
    }
  )
  return run
}

export function awaitOrRetryPartitionProxy(args: {
  profile: BrowserSessionProfile
  state: PartitionInitState
  isCurrentState: () => boolean
  isCurrentProfile: () => boolean
}): Promise<void> {
  const { profile, state, isCurrentState, isCurrentProfile } = args
  if (state.proxyNavWait) {
    return state.proxyNavWait
  }
  let work = state.pendingProxy
  if (!work) {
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
      }
    })
    state.pendingProxy = tracked
    work = tracked
  }
  let wait: Promise<void> | undefined
  wait = awaitBoundedProxyOrThrow(work, profile.partition, () => {
    if (isCurrentState() && isCurrentProfile()) {
      state.proxyNeedsRetry = true
    }
  }).finally(() => {
    if (isCurrentState() && state.proxyNavWait === wait) {
      state.proxyNavWait = null
    }
  })
  state.proxyNavWait = wait
  void wait.catch(() => {})
  return wait
}
