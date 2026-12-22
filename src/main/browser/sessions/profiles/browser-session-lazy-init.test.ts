import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { BrowserSessionLazyInitializer } from './browser-session-lazy-init'
import {
  CookieClearInProgress,
  CookieRestoreTimeout,
  LAZY_SESSION_INIT_BOUND_MS,
  retryPartialCookieRestore
} from './browser-session-lazy-init-state'
import { BrowserSessionProfileMap } from './browser-session-profile-map'

const mockState = vi.hoisted(() => ({
  installPolicies: vi.fn(),
  holdGate: vi.fn(),
  releaseGate: vi.fn(),
  applyInitialProxy: vi.fn(),
  awaitProxies: vi.fn(),
  isProxyReady: vi.fn(),
  restoreCookies: vi.fn(),
  restoreOutcome: vi.fn(),
  unreadReason: vi.fn()
}))

vi.mock('../partition-policies/browser-session-partition-policies', () => ({
  installBrowserSessionPartitionPoliciesSync: mockState.installPolicies
}))

vi.mock('../requests/browser-session-request-gate', () => ({
  holdBrowserSessionRequestGate: mockState.holdGate
}))

vi.mock('../proxy/browser-session-proxy', () => ({
  applyInitialProxyToSession: mockState.applyInitialProxy,
  awaitBrowserSessionProxies: mockState.awaitProxies
}))

vi.mock('../../../network/proxy-settings', () => ({
  isProxySessionApplicationReady: mockState.isProxyReady
}))

vi.mock('../../cookies/session-restore/browser-session-cookie-restore', () => ({
  restoreBrowserSessionCookies: mockState.restoreCookies
}))

vi.mock('../../cookies/session-restore/browser-session-cookie-save-now', () => ({
  readSessionCookieRestoreDetail: () => ({
    outcome: mockState.restoreOutcome(),
    unreadReason: mockState.unreadReason()
  })
}))

const PROFILE: BrowserSessionProfile = {
  id: 'default',
  scope: 'default',
  partition: 'persist:browser-profile-default',
  label: 'Default',
  source: null
}

function createDeferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createInitializer(): BrowserSessionLazyInitializer {
  const profiles = new BrowserSessionProfileMap()
  profiles.set(PROFILE.id, PROFILE)
  const initializer = new BrowserSessionLazyInitializer(profiles)
  initializer.deferIfUnmaterialized(PROFILE.partition)
  return initializer
}

describe('BrowserSessionLazyInitializer invariants', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    mockState.installPolicies.mockReturnValue({})
    mockState.holdGate.mockReturnValue(mockState.releaseGate)
    mockState.applyInitialProxy.mockResolvedValue(true)
    mockState.awaitProxies.mockResolvedValue(undefined)
    mockState.isProxyReady.mockReturnValue(true)
    mockState.restoreCookies.mockResolvedValue(undefined)
    mockState.restoreOutcome.mockReturnValue('complete')
    mockState.unreadReason.mockReturnValue(null)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('rejects on cookie restore timeout, retains timeout without double wait, allows explicit retryWait, and succeeds once restore finishes', async () => {
    const cookieRestore = createDeferred<void>()
    mockState.restoreCookies.mockReturnValueOnce(cookieRestore.promise)
    const initializer = createInitializer()

    const first = initializer.ensureInitialized(PROFILE.partition)
    const firstExpect = expect(first).rejects.toThrow('browser_session_cookie_restore_timeout')
    await vi.advanceTimersByTimeAsync(LAZY_SESSION_INIT_BOUND_MS)
    await firstExpect
    expect(initializer.needsInitialization(PROFILE.partition)).toBe(true)

    // Subsequent non-retry caller sees retained timeout immediately without a second 3 s wait.
    await expect(initializer.ensureInitialized(PROFILE.partition)).rejects.toThrow(
      'browser_session_cookie_restore_timeout'
    )

    // Explicit user retry gets a fresh wait window on the same in-flight restore.
    const retried = initializer.ensureInitialized(PROFILE.partition, { retryWait: true })
    cookieRestore.resolve()
    await expect(retried).resolves.toBeUndefined()
    expect(initializer.needsInitialization(PROFILE.partition)).toBe(false)
  })

  it('propagates fast proxy failure on initial attempt, on retry, and after a later settings proxy failure on a materialized session', async () => {
    mockState.applyInitialProxy.mockResolvedValueOnce(false)
    mockState.awaitProxies.mockRejectedValueOnce(new Error('proxy_down'))
    const initializer = createInitializer()

    await expect(initializer.ensureInitialized(PROFILE.partition)).rejects.toThrow(
      'browser_session_proxy_failed'
    )
    expect(initializer.needsInitialization(PROFILE.partition)).toBe(true)

    await expect(initializer.ensureInitialized(PROFILE.partition)).rejects.toThrow(
      'browser_session_proxy_failed'
    )

    // After recovery succeeds, a subsequent settings-driven proxy failure marks the session unready again.
    mockState.awaitProxies.mockResolvedValueOnce(undefined)
    await expect(initializer.ensureInitialized(PROFILE.partition)).resolves.toBeUndefined()
    expect(initializer.needsInitialization(PROFILE.partition)).toBe(false)

    mockState.isProxyReady.mockReturnValue(false)
    expect(initializer.needsInitialization(PROFILE.partition)).toBe(true)
    mockState.awaitProxies.mockRejectedValueOnce(new Error('settings_proxy_failed'))
    await expect(initializer.ensureInitialized(PROFILE.partition)).rejects.toThrow(
      'browser_session_proxy_failed'
    )
  })

  it('lets imports finish after a proxy failure while keeping navigation gated', async () => {
    mockState.applyInitialProxy.mockResolvedValueOnce(false)
    mockState.awaitProxies.mockRejectedValueOnce(new Error('proxy_down'))
    const initializer = createInitializer()
    await expect(
      initializer.ensureInitialized(PROFILE.partition, { waitForCookieRestore: true })
    ).resolves.toBeUndefined()
    await expect(initializer.ensureInitialized(PROFILE.partition)).rejects.toThrow(
      'browser_session_proxy_failed'
    )
  })

  it('completes cookie-only readiness even when proxy setup is stalled', async () => {
    const stalledProxy = createDeferred<boolean>()
    mockState.applyInitialProxy.mockReturnValueOnce(stalledProxy.promise)
    const initializer = createInitializer()

    await expect(
      initializer.ensureInitialized(PROFILE.partition, { readiness: 'cookies' })
    ).resolves.toBeUndefined()
    expect(initializer.needsInitialization(PROFILE.partition)).toBe(true)
  })

  it('blocks navigation on transient unread snapshot, allows clear recovery, and succeeds on retry', async () => {
    mockState.restoreOutcome.mockReturnValueOnce('unread')
    const initializer = createInitializer()

    await expect(initializer.ensureInitialized(PROFILE.partition)).rejects.toThrow(
      'browser_session_cookie_restore_unread'
    )
    expect(initializer.needsInitialization(PROFILE.partition)).toBe(true)

    // Full cookie clear recovery can still proceed past an unread snapshot.
    mockState.restoreOutcome.mockReturnValueOnce('unread')
    await expect(
      initializer.ensureInitialized(PROFILE.partition, {
        readiness: 'cookies',
        allowUnreadSnapshot: true
      })
    ).resolves.toBeUndefined()

    // A subsequent navigation retry succeeds once the snapshot becomes readable.
    mockState.restoreOutcome.mockReturnValueOnce('complete')
    await expect(initializer.ensureInitialized(PROFILE.partition)).resolves.toBeUndefined()
    expect(initializer.needsInitialization(PROFILE.partition)).toBe(false)
  })

  it('settles unread keychain snapshots only when allowUnreadKeychain is enabled and still rejects other unread causes', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for (const reason of ['keychain_locked', 'keychain_unavailable'] as const) {
        mockState.restoreOutcome.mockReturnValue('unread')
        mockState.unreadReason.mockReturnValue(reason)

        // Default (desktop) callers still fail closed so the UI can guide unlocking.
        const desktop = createInitializer()
        await expect(desktop.ensureInitialized(PROFILE.partition)).rejects.toThrow(
          `browser_session_cookie_restore_unread:${reason}`
        )
        expect(desktop.needsInitialization(PROFILE.partition)).toBe(true)

        // Serve mode configures allowUnreadKeychain once on reset and settles navigation without retrying,
        // while cookie-only callers (imports, copies) still fail closed until a full clear.
        const serve = createInitializer()
        serve.reset(true)
        serve.deferIfUnmaterialized(PROFILE.partition)
        await expect(
          serve.ensureInitialized(PROFILE.partition, {
            readiness: 'navigation',
            waitForCookieRestore: true
          })
        ).resolves.toBeUndefined()
        expect(serve.needsInitialization(PROFILE.partition)).toBe(false)
        await expect(
          serve.ensureInitialized(PROFILE.partition, { waitForCookieRestore: true })
        ).rejects.toThrow(`browser_session_cookie_restore_unread:${reason}`)
        // A background clear retry that recovers the snapshot also unblocks cookie-only callers.
        mockState.restoreOutcome.mockReturnValue('complete')
        mockState.unreadReason.mockReturnValue(null)
        await expect(
          serve.ensureInitialized(PROFILE.partition, { waitForCookieRestore: true })
        ).resolves.toBeUndefined()
        // Explicit clear recovery still works even without a background retry.
        mockState.restoreOutcome.mockReturnValue('unread')
        mockState.unreadReason.mockReturnValue(reason)
        const serveCleared = createInitializer()
        serveCleared.reset(true)
        serveCleared.deferIfUnmaterialized(PROFILE.partition)
        await expect(
          serveCleared.ensureInitialized(PROFILE.partition, {
            readiness: 'navigation',
            waitForCookieRestore: true
          })
        ).resolves.toBeUndefined()
        await expect(
          serveCleared.ensureInitialized(PROFILE.partition, {
            readiness: 'cookies',
            allowUnreadSnapshot: true
          })
        ).resolves.toBeUndefined()
        serveCleared.markCookiesCleared(PROFILE.partition)
        await expect(
          serveCleared.ensureInitialized(PROFILE.partition, { waitForCookieRestore: true })
        ).resolves.toBeUndefined()
      }

      // Non-keychain unread failures stay fatal even with allowUnreadKeychain enabled.
      for (const reason of ['invalid_rows', 'unsupported_format', 'io_error'] as const) {
        mockState.restoreOutcome.mockReturnValue('unread')
        mockState.unreadReason.mockReturnValue(reason)
        const serve = createInitializer()
        serve.reset(true)
        serve.deferIfUnmaterialized(PROFILE.partition)
        await expect(
          serve.ensureInitialized(PROFILE.partition, {
            readiness: 'navigation',
            waitForCookieRestore: true
          })
        ).rejects.toThrow(`browser_session_cookie_restore_unread:${reason}`)
        expect(serve.needsInitialization(PROFILE.partition)).toBe(true)
      }
    } finally {
      warn.mockRestore()
    }
  })

  it('keeps a materialized partition fenced while a clear resolves a failed restore', async () => {
    mockState.restoreOutcome.mockReturnValue('incomplete')
    const initializer = createInitializer()
    await expect(initializer.ensureInitialized(PROFILE.partition)).rejects.toThrow(
      'browser_session_cookie_restore_incomplete'
    )
    initializer.deferIfUnmaterialized(PROFILE.partition)
    expect(initializer.isDeferred(PROFILE.partition)).toBe(false)

    const release = initializer.beginCookieClear(PROFILE.partition)
    const blocked = await initializer
      .ensureInitialized(PROFILE.partition)
      .catch((error: unknown) => {
        if (!(error instanceof CookieClearInProgress)) {
          throw error
        }
        return error
      })
    if (!blocked) {
      throw new Error('Navigation escaped a cookie clear')
    }
    const resumed = blocked.cleared.then(() => initializer.ensureInitialized(PROFILE.partition))
    await initializer.ensureInitialized(PROFILE.partition, {
      readiness: 'cookies',
      allowUnreadSnapshot: true
    })
    initializer.markCookiesCleared(PROFILE.partition)
    release?.()
    await expect(resumed).resolves.toBeUndefined()
    expect(initializer.needsInitialization(PROFILE.partition)).toBe(false)
  })

  it.each(['incomplete', 'unread'])('defers a late %s restore to a clear', async (outcome) => {
    const restore = Promise.withResolvers<void>()
    mockState.restoreCookies.mockReturnValueOnce(restore.promise)
    mockState.restoreOutcome.mockReturnValue(outcome)
    const init = createInitializer()
    const { partition } = PROFILE
    const pending = retryPartialCookieRestore(
      init,
      partition,
      init.ensureInitialized(partition)
    ).catch((error: unknown) => {
      if (!(error instanceof CookieRestoreTimeout)) {
        throw error
      }
      return error
    })
    await vi.advanceTimersByTimeAsync(LAZY_SESSION_INIT_BOUND_MS)
    const timeout = await pending
    if (!timeout) {
      throw new Error('Expected a pending cookie restore')
    }
    const full = init.ensureInitialized(partition, { readiness: 'cookies' })
    const blocked = expect(retryPartialCookieRestore(init, partition, full)).rejects.toBeInstanceOf(
      CookieClearInProgress
    )
    const release = init.beginCookieClear(partition)
    const clearing = init.ensureInitialized(partition, {
      readiness: 'cookies',
      allowUnreadSnapshot: true
    })
    const resumed = timeout.restore.then(() => init.ensureInitialized(partition))
    const result = expect(resumed).resolves.toBeUndefined()
    restore.resolve()
    await Promise.all([clearing, blocked])
    await vi.advanceTimersByTimeAsync(0)
    init.markCookiesCleared(partition)
    release?.()
    await result
    expect(init.needsInitialization(partition)).toBe(false)
  })

  it('shares a single readiness deadline across overlapping callers for the same pending restore', async () => {
    const cookieRestore = createDeferred<void>()
    mockState.restoreCookies.mockReturnValueOnce(cookieRestore.promise)
    const initializer = createInitializer()

    const first = initializer.ensureInitialized(PROFILE.partition)
    const firstExpect = expect(first).rejects.toThrow('browser_session_cookie_restore_timeout')
    await vi.advanceTimersByTimeAsync(LAZY_SESSION_INIT_BOUND_MS - 500)

    const second = initializer.ensureInitialized(PROFILE.partition)
    const secondExpect = expect(second).rejects.toThrow('browser_session_cookie_restore_timeout')
    await vi.advanceTimersByTimeAsync(500)

    await Promise.all([firstExpect, secondExpect])
  })
})
