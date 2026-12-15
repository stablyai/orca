import type { Session } from 'electron'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { installBrowserSessionPartitionPoliciesSync } from '../partition-policies/browser-session-partition-policies'
import { applyInitialProxyToSession } from '../proxy/browser-session-proxy'
import { holdBrowserSessionRequestGate } from '../requests/browser-session-request-gate'
import {
  awaitBoundedCookieRestoreOrThrow,
  awaitOrRetryPartitionProxy,
  createPartitionInitState,
  startPartitionCookieRestore,
  type PartitionInitState
} from './browser-session-lazy-init-state'
import type { BrowserSessionProfileMap } from './browser-session-profile-map'

export type EnsureBrowserSessionInitOptions = {
  /**
   * 'navigation' (default): require both proxy and cookie restoration within the shared navigation bound.
   * 'cookies': require only local cookie restoration to finish (never blocked by network proxy setup).
   */
  readiness?: 'navigation' | 'cookies'
  /** Wait for full session-cookie restoration instead of the bounded navigation wait. */
  waitForCookieRestore?: boolean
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

  markCreated(partition: string): void {
    const state = createPartitionInitState(false)
    state.cookieRestoreSettled = true
    this.states.set(partition, state)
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
      state.proxyNavWait !== null ||
      state.cookieRestoreNeedsRetry ||
      (state.cookieRestore !== null && !state.cookieRestoreSettled)
    )
  }

  whenInitializing(partition: string): Promise<void> | null {
    const state = this.states.get(partition)
    if (!state || state.deferred) {
      return null
    }
    const proxyWait = this.pendingProxyNavWait(partition, state)
    const cookieWait = this.pendingCookieNavWait(partition, state)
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
    const waits: Promise<void>[] = []
    if (!cookiesOnly) {
      const proxyWait = this.pendingProxyNavWait(partition, state)
      if (proxyWait) {
        waits.push(proxyWait)
      }
    }
    const cookieWait = fullCookies
      ? this.awaitFullCookieRestore(partition, state)
      : this.pendingCookieNavWait(partition, state)
    if (cookieWait) {
      waits.push(cookieWait)
    }
    if (waits.length > 0) {
      await Promise.all(waits)
    }
    this.assertActiveProfile(partition, wasLocalProfile)
  }

  private pendingProxyNavWait(partition: string, state: PartitionInitState): Promise<void> | null {
    if (state.proxyNavWait) {
      return state.proxyNavWait
    }
    if (state.pendingProxy === null && !state.proxyNeedsRetry) {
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
      isCurrentProfile: () => this.profiles.get(profile.id)?.partition === partition
    })
  }

  private pendingCookieNavWait(partition: string, state: PartitionInitState): Promise<void> | null {
    if (state.cookieRestoreSettled) {
      return null
    }
    if (state.cookieRestoreNavWait) {
      return state.cookieRestoreNavWait
    }
    const run = this.ensureCookieRestoreStarted(partition, state)
    if (!run) {
      return null
    }
    const isCurrentState = (): boolean => this.states.get(partition) === state
    let wait: Promise<void> | undefined
    wait = awaitBoundedCookieRestoreOrThrow(run).finally(() => {
      if (isCurrentState() && state.cookieRestoreNavWait === wait) {
        state.cookieRestoreNavWait = null
      }
    })
    state.cookieRestoreNavWait = wait
    void wait.catch(() => {})
    return wait
  }

  private ensureCookieRestoreStarted(
    partition: string,
    state: PartitionInitState
  ): Promise<void> | null {
    if (state.cookieRestore) {
      return state.cookieRestore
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
    state: PartitionInitState
  ): Promise<void> | null {
    if (state.cookieRestoreSettled) {
      return null
    }
    return this.ensureCookieRestoreStarted(partition, state)
  }
}
