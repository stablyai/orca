import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import {
  withTimeout,
  withTimeoutResult
} from '../../../../shared/concurrency/promise-timeout-fallback'
import { awaitBrowserSessionProxies } from '../proxy/browser-session-proxy'

// Matches launch-time cookie-restore bound; waitForTabRegistration's 11 s default accounts for 3 s + 5 s extensions.
export const LAZY_SESSION_INIT_BOUND_MS = 3_000

export type PartitionInitState = {
  deferred: boolean
  init: Promise<void> | null
  settled: boolean
  cookieRestore: Promise<void> | null
  cookieRestoreSettled: boolean
  cookieRestoreNeedsRetry: boolean
  proxyNeedsRetry: boolean
  pendingProxy: Promise<unknown> | null
  proxyRetry: Promise<void> | null
}

export function createPartitionInitState(deferred: boolean): PartitionInitState {
  return {
    deferred,
    init: null,
    settled: false,
    cookieRestore: null,
    cookieRestoreSettled: false,
    cookieRestoreNeedsRetry: false,
    proxyNeedsRetry: false,
    pendingProxy: null,
    proxyRetry: null
  }
}

export const boundedNavWait = (promise: Promise<void>): Promise<void> =>
  withTimeout(
    promise.catch(() => {}),
    LAZY_SESSION_INIT_BOUND_MS,
    undefined
  )

export const awaitBoundedProxyOrThrow = async (work: Promise<unknown>): Promise<void> => {
  const outcome = await withTimeoutResult(work, LAZY_SESSION_INIT_BOUND_MS)
  if (!outcome.ok) {
    throw new Error('browser_session_proxy_timeout')
  }
}

export function startPartitionCookieRestore(args: {
  profile: BrowserSessionProfile
  state: PartitionInitState
  isCurrentState: () => boolean
  isCurrentProfile: () => boolean
  restore: (profiles: readonly BrowserSessionProfile[]) => Promise<void>
}): Promise<void> {
  const { profile, state, isCurrentState, isCurrentProfile, restore } = args
  state.cookieRestoreNeedsRetry = false
  state.cookieRestoreSettled = false
  const run = restore([profile])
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

export function retryPartitionProxy(args: {
  profile: BrowserSessionProfile
  state: PartitionInitState
  isCurrentState: () => boolean
}): Promise<void> {
  const { profile, state, isCurrentState } = args
  if (state.proxyRetry) {
    return state.proxyRetry
  }
  let work = state.pendingProxy
  if (!work) {
    const attempt = awaitBrowserSessionProxies([profile]).then(
      () => {
        if (isCurrentState()) {
          state.proxyNeedsRetry = false
        }
      },
      () => {
        console.warn('[proxy] Failed to apply network proxy settings to browser sessions')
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
  let retry: Promise<void> | undefined
  retry = awaitBoundedProxyOrThrow(work).finally(() => {
    if (isCurrentState() && state.proxyRetry === retry) {
      state.proxyRetry = null
    }
  })
  state.proxyRetry = retry
  return retry
}
