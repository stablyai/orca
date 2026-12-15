import type { Session } from 'electron'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import { installBrowserSessionPartitionPoliciesSync } from '../partition-policies/browser-session-partition-policies'
import { applyInitialProxyToSession } from '../proxy/browser-session-proxy'
import { holdBrowserSessionRequestGate } from '../requests/browser-session-request-gate'
import {
  boundedNavWait,
  createPartitionInitState,
  LAZY_SESSION_INIT_BOUND_MS,
  retryPartitionProxy,
  startPartitionCookieRestore,
  type PartitionInitState
} from './browser-session-lazy-init-state'
import type { BrowserSessionProfileMap } from './browser-session-profile-map'

export type EnsureBrowserSessionInitOptions = {
  /** Wait for full session-cookie restoration instead of the 3 s navigation bound (for imports/migrations). */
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
    } else if (!existing.init) {
      existing.deferred = true
    }
  }

  markCreated(partition: string): void {
    const state = createPartitionInitState(false)
    state.init = Promise.resolve()
    state.settled = true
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

  /** Side-effect-free predicate: true if first-use init, cookie restore, or proxy retry is still needed. */
  needsInitialization(partition: string): boolean {
    const state = this.states.get(partition)
    if (!state) {
      return false
    }
    return (
      state.deferred ||
      state.proxyNeedsRetry ||
      state.proxyRetry !== null ||
      state.cookieRestoreNeedsRetry ||
      (!state.settled && state.init !== null) ||
      (state.cookieRestore !== null && !state.cookieRestoreSettled)
    )
  }

  whenInitializing(partition: string): Promise<void> | null {
    const state = this.states.get(partition)
    if (!state) {
      return null
    }
    const base = state.settled ? null : state.init
    const needsProxy = !base && (state.proxyNeedsRetry || state.proxyRetry !== null)
    const pendingCookies = base ? null : this.pendingCookieNavWait(partition, state)
    const waits = [base, needsProxy ? this.retryProxy(partition) : null, pendingCookies].filter(
      (wait): wait is Promise<void> => wait !== null
    )
    if (waits.length === 0) {
      return null
    }
    const wasLocalProfile = this.profiles.idForPartition(partition) !== null
    const combined = waits.length === 1 ? waits[0]! : Promise.all(waits).then(() => undefined)
    return combined.then(() => this.assertActiveProfile(partition, wasLocalProfile))
  }

  private pendingCookieNavWait(partition: string, state: PartitionInitState): Promise<void> | null {
    if (state.cookieRestore && !state.cookieRestoreSettled) {
      return boundedNavWait(state.cookieRestore)
    }
    return state.cookieRestoreNeedsRetry
      ? boundedNavWait(this.awaitFullCookieRestore(partition))
      : null
  }

  private assertActiveProfile(partition: string, wasLocalProfile: boolean): void {
    if (wasLocalProfile && this.profiles.idForPartition(partition) === null) {
      throw new Error('browser_profile_deleted')
    }
  }

  ensureInitialized(partition: string, options?: EnsureBrowserSessionInitOptions): Promise<void> {
    const state = this.states.get(partition)
    if (state?.init) {
      // Only retry proxy/cookies if the initial attempt had already settled before this caller arrived.
      return this.finishEnsure(partition, state.init, options, state.settled, true)
    }
    if (!state?.deferred) {
      const isKnownLocal = this.profiles.idForPartition(partition) !== null
      return this.finishEnsure(partition, Promise.resolve(), options, true, isKnownLocal)
    }
    const profile = this.activeProfile(partition)
    if (!profile) {
      state.deferred = false
      return Promise.resolve()
    }
    // Mandatory policies and the request gate fail closed synchronously so proxy init cannot fail open.
    let sess: Session
    let releaseGate: (() => void) | null = null
    try {
      sess = installBrowserSessionPartitionPoliciesSync(profile)
      releaseGate = holdBrowserSessionRequestGate(sess)
    } catch (error) {
      releaseGate?.()
      return Promise.reject(error)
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
    let init: Promise<void> | undefined
    init = (async () => {
      try {
        const { restoreBrowserSessionCookies } =
          await import('../../cookies/session-restore/browser-session-cookie-restore')
        if (!isCurrentProfile()) {
          throw new Error('browser_profile_deleted')
        }
        const fullCookieRestore = startPartitionCookieRestore({
          profile,
          state,
          isCurrentState,
          isCurrentProfile,
          restore: restoreBrowserSessionCookies
        })
        // Overall 3 s bound covers both proxy and cookie restore so a hung proxy fails explicitly.
        const [proxyOutcome] = await Promise.all([
          withTimeoutResult(proxyReady, LAZY_SESSION_INIT_BOUND_MS),
          boundedNavWait(fullCookieRestore)
        ])
        if (!isCurrentProfile()) {
          throw new Error('browser_profile_deleted')
        }
        if (!proxyOutcome.ok) {
          state.proxyNeedsRetry = true
          console.warn(
            '[proxy] Timed out applying network proxy settings to browser partition',
            partition
          )
          // Policies and cookie restore already started; fail navigation explicitly while proxy stays fail-closed.
          if (isCurrentState() && state.init === init) {
            state.init = Promise.resolve()
            state.settled = true
          }
          throw new Error('browser_session_proxy_timeout')
        }
        if (isCurrentState() && state.init === init) {
          state.settled = true
        }
      } catch (error) {
        if (isCurrentState() && state.init === init) {
          state.init = null
          state.cookieRestore = null
          state.cookieRestoreSettled = false
          if (isCurrentProfile()) {
            state.deferred = true
            this.profiles.invalidateSessionIndex()
          }
        }
        throw error
      }
    })()
    state.init = init
    return this.finishEnsure(partition, init, options, false, true)
  }

  private async finishEnsure(
    partition: string,
    base: Promise<void>,
    options: EnsureBrowserSessionInitOptions | undefined,
    allowPostInitRetry: boolean,
    wasLocalProfile: boolean
  ): Promise<void> {
    await base
    this.assertActiveProfile(partition, wasLocalProfile)
    const state = this.states.get(partition)
    if (allowPostInitRetry && state) {
      const waits: Promise<void>[] = []
      if (state.proxyNeedsRetry || state.proxyRetry !== null) {
        waits.push(this.retryProxy(partition))
      }
      const cookieWait = options?.waitForCookieRestore
        ? null
        : this.pendingCookieNavWait(partition, state)
      if (cookieWait) {
        waits.push(cookieWait)
      }
      if (waits.length > 0) {
        await Promise.all(waits)
        this.assertActiveProfile(partition, wasLocalProfile)
      }
    }
    if (options?.waitForCookieRestore) {
      await this.awaitFullCookieRestore(partition)
      this.assertActiveProfile(partition, wasLocalProfile)
    }
  }

  private async awaitFullCookieRestore(partition: string): Promise<void> {
    const state = this.states.get(partition)
    if (!state) {
      return
    }
    if (state.cookieRestore) {
      await state.cookieRestore
      return
    }
    if (!state.cookieRestoreNeedsRetry) {
      return
    }
    const profile = this.activeProfile(partition)
    if (!profile) {
      state.cookieRestoreNeedsRetry = false
      throw new Error('browser_profile_deleted')
    }
    const { restoreBrowserSessionCookies } =
      await import('../../cookies/session-restore/browser-session-cookie-restore')
    const isCurrentState = (): boolean => this.states.get(partition) === state
    const isCurrentProfile = (): boolean => this.profiles.get(profile.id)?.partition === partition
    if (!isCurrentState() || !isCurrentProfile()) {
      throw new Error('browser_profile_deleted')
    }
    const retry =
      state.cookieRestore ??
      startPartitionCookieRestore({
        profile,
        state,
        isCurrentState,
        isCurrentProfile,
        restore: restoreBrowserSessionCookies
      })
    await retry
  }

  private retryProxy(partition: string): Promise<void> {
    const state = this.states.get(partition)
    if (!state) {
      return Promise.resolve()
    }
    const profile = this.activeProfile(partition)
    if (!profile) {
      state.proxyNeedsRetry = false
      return Promise.resolve()
    }
    return retryPartitionProxy({
      profile,
      state,
      isCurrentState: () => this.states.get(partition) === state
    })
  }
}
