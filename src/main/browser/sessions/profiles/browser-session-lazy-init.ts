import type { Session } from 'electron'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { isProxySessionApplicationReady } from '../../../network/proxy-settings'
import { isBrowserRoutePartition } from '../../routing/partitions/browser-route-identity'
import {
  isBrowserRoutePartitionCookiesReady,
  whenBrowserRoutePartitionCookiesReady
} from '../../cookies/session-restore/browser-session-cookie-route-restore'
import { installBrowserSessionPartitionPoliciesSync } from '../partition-policies/browser-session-partition-policies'
import { applyInitialProxyToSession } from '../proxy/browser-session-proxy'
import { holdBrowserSessionRequestGate } from '../requests/browser-session-request-gate'
import {
  awaitOrRetryPartitionProxy,
  awaitRetainedCookieNavWait,
  createPartitionInitState,
  isCookieRestoreRecoverableByClearError,
  startPartitionCookieRestore,
  type PartitionInitState
} from './browser-session-lazy-init-state'
import { isCookiePartitionClearing } from '../../cookies/refresh/browser-cookie-import-record'
import type { BrowserSessionProfileMap } from './browser-session-profile-map'

export type EnsureBrowserSessionInitOptions = {
  /**
   * 'navigation' (default): require both proxy and cookie restoration within the shared navigation bound.
   * 'cookies': require only local cookie restoration to finish (never blocked by network proxy setup).
   */
  readiness?: 'navigation' | 'cookies'
  /** Wait for full session-cookie restoration instead of the bounded navigation wait. */
  waitForCookieRestore?: boolean
  /** Allow an unread snapshot failure to pass (for full cookie clear recovery). */
  allowUnreadSnapshot?: boolean
  /** Start a fresh bounded wait window when a prior navigation bound already timed out. */
  retryWait?: boolean
}

/** Tracks persisted local browser profiles whose Chromium StoragePartition is deferred until first use. */
export class BrowserSessionLazyInitializer {
  private readonly states = new Map<string, PartitionInitState>()

  constructor(private readonly profiles: BrowserSessionProfileMap) {}

  reset(): void {
    this.states.clear()
  }

  deferIfUnmaterialized(partition: string): void {
    const existing = this.states.get(partition)
    if (!existing) {
      this.states.set(partition, createPartitionInitState(true))
    } else if (
      !existing.cookieRestore &&
      !existing.cookieRestoreSettled &&
      !existing.pendingProxy
    ) {
      existing.deferred = true
    }
  }

  markCreated(partition: string, sess: Session | null = null): void {
    const state = createPartitionInitState(false, sess)
    state.cookieRestoreSettled = true
    this.states.set(partition, state)
  }

  markCookiesCleared(partition: string): void {
    const state = this.states.get(partition)
    if (state && !state.deferred && !state.cookieRestore) {
      state.cookieRestoreNeedsRetry = false
      state.cookieRestoreSettled = true
      state.cookieRestoreNavWait = null
    }
  }

  forget(partition: string): Promise<void> | null {
    const pendingCookieRestore = this.states.get(partition)?.cookieRestore ?? null
    this.states.delete(partition)
    return pendingCookieRestore
  }

  private activeProfile(partition: string): BrowserSessionProfile | undefined {
    const profileId = this.profiles.idForPartition(partition)
    return profileId ? this.profiles.get(profileId) : undefined
  }

  isDeferred(partition: string): boolean {
    return this.states.get(partition)?.deferred === true
  }

  private isMaterializedProxyUnready(state: PartitionInitState): boolean {
    return (
      !state.deferred && state.session !== null && !isProxySessionApplicationReady(state.session)
    )
  }

  /** Side-effect-free predicate: true if first-use init, cookie restore, or proxy readiness is still needed. */
  needsInitialization(partition: string): boolean {
    const state = this.states.get(partition)
    if (!state) {
      return false
    }
    return (
      state.deferred ||
      state.pendingProxy !== null ||
      state.proxyNeedsRetry ||
      this.isMaterializedProxyUnready(state) ||
      state.cookieRestoreNeedsRetry ||
      (state.cookieRestore !== null && !state.cookieRestoreSettled)
    )
  }

  pendingExtensionAttachWait(partition: string, isLocalProfile: boolean): Promise<void> | null {
    if (isLocalProfile) {
      return this.needsInitialization(partition) ? this.ensureInitialized(partition) : null
    }
    return isBrowserRoutePartition(partition) && !isBrowserRoutePartitionCookiesReady(partition)
      ? whenBrowserRoutePartitionCookiesReady(partition)
      : null
  }

  whenInitializing(partition: string): Promise<void> | null {
    const state = this.states.get(partition)
    if (!state || state.deferred) {
      return null
    }
    const proxyWait = this.pendingProxyNavWait(partition, state, false)
    const cookieWait = this.pendingCookieNavWait(partition, state, false)
    const waits = [proxyWait, cookieWait].filter((wait): wait is Promise<void> => wait !== null)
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

  private materializeIfDeferred(partition: string, state: PartitionInitState): void {
    if (!state.deferred) {
      return
    }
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
    const proxyReady = applyInitialProxyToSession(sess, isCurrentProfile)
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
    startPartitionCookieRestore({
      profile,
      state,
      isCurrentState,
      isCurrentProfile
    })
  }

  ensureInitialized(partition: string, options?: EnsureBrowserSessionInitOptions): Promise<void> {
    if (isCookiePartitionClearing(partition) && !options?.allowUnreadSnapshot) {
      return Promise.reject(new Error('browser_session_cookie_clear_in_progress'))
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
    const cookiesOnly = options?.readiness === 'cookies'
    const fullCookies = cookiesOnly || options?.waitForCookieRestore === true
    const retryWait = options?.retryWait === true
    const waits: Promise<void>[] = []
    if (!cookiesOnly) {
      const proxyWait = this.pendingProxyNavWait(partition, state, retryWait)
      if (proxyWait) {
        waits.push(proxyWait)
      }
    }
    const cookieWait = fullCookies
      ? this.awaitFullCookieRestore(partition, state, options?.allowUnreadSnapshot === true)
      : this.pendingCookieNavWait(partition, state, retryWait)
    if (cookieWait) {
      waits.push(cookieWait)
    }
    if (waits.length > 0) {
      await Promise.all(waits)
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
    if (state.cookieRestoreSettled) {
      return null
    }
    const run = this.ensureCookieRestoreStarted(partition, state, false)
    return run ? awaitRetainedCookieNavWait(state, run, retryWait) : null
  }

  private ensureCookieRestoreStarted(
    partition: string,
    state: PartitionInitState,
    allowDuringClear: boolean
  ): Promise<void> | null {
    if (state.cookieRestore) {
      return state.cookieRestore
    }
    if (isCookiePartitionClearing(partition)) {
      return allowDuringClear
        ? null
        : Promise.reject(new Error('browser_session_cookie_clear_in_progress'))
    }
    if (!state.cookieRestoreNeedsRetry) {
      return null
    }
    const profile = this.activeProfile(partition)
    if (!profile) {
      state.cookieRestoreNeedsRetry = false
      return Promise.reject(new Error('browser_profile_deleted'))
    }
    const isCurrentState = (): boolean => this.states.get(partition) === state
    const isCurrentProfile = (): boolean => this.profiles.get(profile.id)?.partition === partition
    return startPartitionCookieRestore({
      profile,
      state,
      isCurrentState,
      isCurrentProfile
    })
  }

  private awaitFullCookieRestore(
    partition: string,
    state: PartitionInitState,
    allowUnreadSnapshot: boolean
  ): Promise<void> | null {
    if (state.cookieRestoreSettled) {
      return null
    }
    const run = this.ensureCookieRestoreStarted(partition, state, allowUnreadSnapshot)
    if (!run || !allowUnreadSnapshot) {
      return run
    }
    return run.catch((error: unknown) => {
      if (isCookieRestoreRecoverableByClearError(error)) {
        return
      }
      throw error
    })
  }
}
