import type { Session } from 'electron'
import type { BrowserSessionProfile } from '#shared/browser/workspaces/browser-workspace-types'
import { isProxySessionApplicationReady } from '../../../network/proxy-settings'
import { installBrowserSessionPartitionPoliciesSync } from '../partition-policies/browser-session-partition-policies'
import { applyInitialProxyToSession } from '../proxy/browser-session-proxy'
import { holdBrowserSessionRequestGate } from '../requests/browser-session-request-gate'
import {
  awaitOrRetryPartitionProxy,
  awaitRetainedCookieNavWait,
  CookieClearInProgress,
  createPartitionInitState,
  isCookieRestoreRecoverableByClearError,
  startPartitionCookieRestore,
  type PartitionInitState
} from './browser-session-lazy-init-state'
import { verifyUnreadKeychainResolvedForCookies } from './browser-session-lazy-init-unread'
import type { BrowserSessionProfileMap } from './browser-session-profile-map'

export type EnsureBrowserSessionInitOptions = {
  /**
   * 'navigation' (default): require both proxy and cookie restoration within the shared navigation bound.
   * 'cookies': require only local cookie restoration to finish (never blocked by network proxy setup).
   */
  readiness?: 'navigation' | 'cookies'
  /** Cookie imports and copies use this legacy flag for cookie-only readiness. */
  waitForCookieRestore?: boolean
  /** Allow an unread snapshot failure to pass (for full cookie clear recovery). */
  allowUnreadSnapshot?: boolean
  /** Start a fresh bounded wait window when a prior navigation bound already timed out. */
  retryWait?: boolean
}

/** Tracks persisted local browser profiles whose Chromium StoragePartition is deferred until first use. */
export class BrowserSessionLazyInitializer {
  private readonly states = new Map<string, PartitionInitState>()
  private readonly clearing = new Map<string, Promise<void>>()
  private allowUnreadKeychain = false

  constructor(private readonly profiles: BrowserSessionProfileMap) {}

  reset(allowUnreadKeychain = false): void {
    this.states.clear()
    this.clearing.clear()
    this.allowUnreadKeychain = allowUnreadKeychain
  }

  deferIfUnmaterialized(partition: string): void {
    if (!this.states.has(partition)) {
      this.states.set(partition, createPartitionInitState(true))
    }
  }

  markCreated(partition: string, sess: Session | null = null): void {
    const state = createPartitionInitState(false, sess)
    state.cookieRestoreSettled = true
    this.states.set(partition, state)
  }

  pendingCookieClear = (partition: string): Promise<void> | undefined =>
    this.clearing.get(partition)

  beginCookieClear(partition: string): (() => void) | null {
    if (this.clearing.has(partition)) {
      return null
    }
    const clear = Promise.withResolvers<void>()
    this.clearing.set(partition, clear.promise)
    return () => {
      if (this.clearing.get(partition) === clear.promise) {
        this.clearing.delete(partition)
      }
      clear.resolve()
    }
  }

  markCookiesCleared(partition: string): void {
    const state = this.states.get(partition)
    if (!state || state.deferred || (state.cookieRestore && !state.cookieRestoreSettled)) {
      return
    }
    state.unreadKeychainReason = null
    if (!state.cookieRestore) {
      Object.assign(state, {
        cookieRestoreNeedsRetry: false,
        cookieRestoreSettled: true,
        cookieRestoreNavWait: null
      })
    }
  }

  forget(partition: string): Promise<void> | null {
    const pending = this.states.get(partition)?.cookieRestore ?? null
    this.states.delete(partition)
    return pending
  }

  private activeProfile = (partition: string): BrowserSessionProfile | undefined => {
    const id = this.profiles.idForPartition(partition)
    return id ? this.profiles.get(id) : undefined
  }

  isDeferred = (partition: string): boolean => this.states.get(partition)?.deferred === true

  private isMaterializedProxyUnready = (state: PartitionInitState): boolean =>
    !state.deferred && state.session !== null && !isProxySessionApplicationReady(state.session)

  /** Side-effect-free predicate: true if first-use init, cookie restore, or proxy readiness is still needed. */
  needsInitialization(partition: string): boolean {
    const state = this.states.get(partition)
    if (!state) {
      return false
    }
    return (
      this.clearing.has(partition) ||
      state.deferred ||
      state.pendingProxy !== null ||
      state.proxyNeedsRetry ||
      this.isMaterializedProxyUnready(state) ||
      state.cookieRestoreNeedsRetry ||
      (state.cookieRestore !== null && !state.cookieRestoreSettled)
    )
  }

  whenInitializing(partition: string): Promise<void> | null {
    const clearing = this.clearing.get(partition)
    if (clearing) {
      return Promise.reject(new CookieClearInProgress(clearing))
    }
    const state = this.states.get(partition)
    if (!state || state.deferred) {
      return null
    }
    const waits = [
      this.pendingProxyNavWait(partition, state, false),
      this.pendingCookieNavWait(partition, state, false)
    ].filter((wait): wait is Promise<void> => wait !== null)
    if (waits.length === 0) {
      return null
    }
    const wasLocalProfile = this.profiles.idForPartition(partition) !== null
    const combined = waits.length === 1 ? waits[0]! : Promise.all(waits).then(() => undefined)
    return combined.then(() => this.assertActiveProfile(partition, wasLocalProfile))
  }

  private assertActiveProfile(partition: string, wasLocalProfile: boolean): void {
    if (wasLocalProfile && this.profiles.idForPartition(partition) === null) {
      throw new Error('browser_profile_deleted')
    }
  }

  private startCookieRestore(
    partition: string,
    profile: BrowserSessionProfile,
    state: PartitionInitState
  ): Promise<void> {
    return startPartitionCookieRestore({
      profile,
      state,
      isCurrentState: () => this.states.get(partition) === state,
      isCurrentProfile: () => this.profiles.get(profile.id)?.partition === partition,
      allowUnreadKeychain: this.allowUnreadKeychain
    })
  }

  private materializeIfDeferred(partition: string, state: PartitionInitState): void {
    const profile = this.activeProfile(partition)
    if (!profile) {
      state.deferred = false
      return
    }
    // Mandatory policies and the request gate fail closed synchronously so proxy init cannot fail open.
    let sess: Session
    let releaseGate: (() => void) | null = null
    try {
      sess = installBrowserSessionPartitionPoliciesSync(profile)
      releaseGate = holdBrowserSessionRequestGate(sess)
    } catch (error) {
      releaseGate?.()
      throw error
    }
    state.deferred = false
    state.session = sess
    this.profiles.invalidateSessionIndex()
    const isCurrentState = (): boolean => this.states.get(partition) === state
    const isCurrentProfile = (): boolean => this.profiles.get(profile.id)?.partition === partition
    const proxyReady = applyInitialProxyToSession(sess, isCurrentProfile, profile.owner)
    state.pendingProxy = proxyReady
    void proxyReady
      .then((applied) => {
        if (!isCurrentState()) {
          return
        }
        if (state.pendingProxy === proxyReady) {
          state.pendingProxy = null
          if (state.proxyNavWait?.work === proxyReady) {
            state.proxyNavWait = null
          }
        }
        if (applied) {
          state.proxyNeedsRetry = false
        } else if (isCurrentProfile()) {
          state.proxyNeedsRetry = true
        }
      })
      .finally(() => releaseGate?.())
    this.startCookieRestore(partition, profile, state)
  }

  ensureInitialized(partition: string, options?: EnsureBrowserSessionInitOptions): Promise<void> {
    const clearing = this.clearing.get(partition)
    if (clearing && !options?.allowUnreadSnapshot) {
      return Promise.reject(new CookieClearInProgress(clearing))
    }
    const state = this.states.get(partition)
    const wasLocalProfile = this.profiles.idForPartition(partition) !== null
    if (!state) {
      return Promise.resolve()
    }
    if (state.deferred) {
      try {
        this.materializeIfDeferred(partition, state)
      } catch (error) {
        return Promise.reject(error)
      }
    }
    return this.awaitReadiness(partition, state, options, wasLocalProfile)
  }

  private async awaitReadiness(
    partition: string,
    state: PartitionInitState,
    options: EnsureBrowserSessionInitOptions | undefined,
    wasLocalProfile: boolean
  ): Promise<void> {
    const cookiesOnly =
      options?.readiness === 'cookies' ||
      (options?.readiness === undefined && options?.waitForCookieRestore === true)
    const fullCookies = cookiesOnly || options?.waitForCookieRestore === true
    const retryWait = options?.retryWait === true
    const waits = [
      cookiesOnly ? null : this.pendingProxyNavWait(partition, state, retryWait),
      fullCookies
        ? this.awaitFullCookieRestore(partition, state, options?.allowUnreadSnapshot === true)
        : this.pendingCookieNavWait(partition, state, retryWait)
    ].filter((wait): wait is Promise<void> => wait !== null)
    if (waits.length > 0) {
      await Promise.all(waits)
    }
    if (cookiesOnly && !options?.allowUnreadSnapshot && state.unreadKeychainReason) {
      await verifyUnreadKeychainResolvedForCookies(partition, state.unreadKeychainReason, () =>
        this.assertActiveProfile(partition, wasLocalProfile)
      )
      state.unreadKeychainReason = null
    }
    this.assertActiveProfile(partition, wasLocalProfile)
  }

  private pendingProxyNavWait(
    partition: string,
    state: PartitionInitState,
    retryWait: boolean
  ): Promise<void> | null {
    if (
      state.pendingProxy === null &&
      !state.proxyNeedsRetry &&
      !this.isMaterializedProxyUnready(state)
    ) {
      return null
    }
    const profile = this.activeProfile(partition)
    if (!profile) {
      state.proxyNeedsRetry = false
      return null
    }
    return awaitOrRetryPartitionProxy({
      profile,
      state,
      isCurrentState: () => this.states.get(partition) === state,
      isCurrentProfile: () => this.profiles.get(profile.id)?.partition === partition,
      retryWait
    })
  }

  private pendingCookieNavWait(
    partition: string,
    state: PartitionInitState,
    retryWait: boolean
  ): Promise<void> | null {
    const run = this.ensureCookieRestoreStarted(partition, state, false)
    return run ? awaitRetainedCookieNavWait(state, run, retryWait) : null
  }

  private ensureCookieRestoreStarted(
    partition: string,
    state: PartitionInitState,
    allowDuringClear: boolean
  ): Promise<void> | null {
    if (state.cookieRestoreSettled) {
      return null
    }
    if (state.cookieRestore) {
      return state.cookieRestore
    }
    const clearing = this.clearing.get(partition)
    if (clearing) {
      return allowDuringClear ? null : Promise.reject(new CookieClearInProgress(clearing))
    }
    if (!state.cookieRestoreNeedsRetry) {
      return null
    }
    const profile = this.activeProfile(partition)
    if (!profile) {
      state.cookieRestoreNeedsRetry = false
      return Promise.reject(new Error('browser_profile_deleted'))
    }
    return this.startCookieRestore(partition, profile, state)
  }

  private awaitFullCookieRestore(
    partition: string,
    state: PartitionInitState,
    allowUnreadSnapshot: boolean
  ): Promise<void> | null {
    const run = this.ensureCookieRestoreStarted(partition, state, allowUnreadSnapshot)
    if (!run || !allowUnreadSnapshot) {
      return run
    }
    return run.catch((error: unknown) => {
      if (!isCookieRestoreRecoverableByClearError(error)) {
        throw error
      }
    })
  }
}
