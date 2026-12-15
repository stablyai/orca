import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { BrowserSessionLazyInitializer } from './browser-session-lazy-init'
import { LAZY_SESSION_INIT_BOUND_MS } from './browser-session-lazy-init-state'
import { BrowserSessionProfileMap } from './browser-session-profile-map'

const mockState = vi.hoisted(() => ({
  installPolicies: vi.fn(),
  holdGate: vi.fn(),
  releaseGate: vi.fn(),
  applyInitialProxy: vi.fn(),
  awaitProxies: vi.fn(),
  restoreCookies: vi.fn()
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

vi.mock('../../cookies/session-restore/browser-session-cookie-restore', () => ({
  restoreBrowserSessionCookies: mockState.restoreCookies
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
    mockState.restoreCookies.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('rejects on cookie restore timeout instead of allowing unauthenticated navigation, then succeeds after restore finishes', async () => {
    const cookieRestore = createDeferred<void>()
    mockState.restoreCookies.mockReturnValueOnce(cookieRestore.promise)
    const initializer = createInitializer()

    const first = initializer.ensureInitialized(PROFILE.partition)
    const firstExpect = expect(first).rejects.toThrow('browser_session_cookie_restore_timeout')
    await vi.advanceTimersByTimeAsync(LAZY_SESSION_INIT_BOUND_MS)
    await firstExpect
    expect(initializer.needsInitialization(PROFILE.partition)).toBe(true)

    cookieRestore.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await expect(initializer.ensureInitialized(PROFILE.partition)).resolves.toBeUndefined()
    expect(initializer.needsInitialization(PROFILE.partition)).toBe(false)
  })

  it('propagates fast proxy failure on initial attempt and on retry', async () => {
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
    expect(initializer.needsInitialization(PROFILE.partition)).toBe(true)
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
