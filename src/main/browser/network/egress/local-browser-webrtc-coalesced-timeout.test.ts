import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { app, session } from 'electron'
import { ORCA_BROWSER_PARTITION } from '../../../../shared/browser/browser-session-partition'
import { PROXY_PROBE_URL } from '../../../network/proxy-policy-resolution'
import { applyProxySettingsToSession } from '../../../network/proxy-settings'
import {
  FOCUS_REVERIFY_COOLDOWN_MS,
  reverifyLocalBrowserWebRtcPolicies,
  syncLocalBrowserWebRtcPolicyForGuest
} from './local-browser-webrtc-policy'

type FakeSession = Electron.Session & {
  partition: string
  setProxyMock: ReturnType<typeof vi.fn>
  resolveProxyMock: ReturnType<typeof vi.fn>
}

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  const sessions = new Map<string, FakeSession>()
  const getSession = (partition: string): FakeSession => {
    let existing = sessions.get(partition)
    if (!existing) {
      const setProxyMock = vi.fn(async () => {})
      const resolveProxyMock = vi.fn(async () => 'DIRECT')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Electron Session test double covering proxy resolution.
      existing = {
        partition,
        setProxy: setProxyMock,
        resolveProxy: resolveProxyMock,
        closeAllConnections: vi.fn(async () => {}),
        setProxyMock,
        resolveProxyMock
      } as unknown as FakeSession
      sessions.set(partition, existing)
    }
    return existing
  }
  return {
    app: new Emitter(),
    powerMonitor: new Emitter(),
    session: { defaultSession: getSession(''), fromPartition: getSession },
    webFrameMain: { fromId: vi.fn(() => undefined) }
  }
})

type WebRtcPolicy = 'default' | 'default_public_interface_only' | 'disable_non_proxied_udp'

class FakeGuestWebContents extends EventEmitter {
  readonly session: Electron.Session
  readonly mainFrame = { frameTreeNodeId: 1, url: 'about:blank', isDestroyed: () => false }
  private destroyed = false
  private policy: WebRtcPolicy = 'disable_non_proxied_udp'
  private currentUrl: string

  constructor(guestSession: Electron.Session, url: string) {
    super()
    this.session = guestSession
    this.currentUrl = url
    this.mainFrame.url = url
  }

  getType = (): string => 'webview'
  isDestroyed = (): boolean => this.destroyed
  isLoading = (): boolean => false
  getURL = (): string => this.currentUrl
  close = (): void => {
    if (this.destroyed) {
      return
    }
    this.destroyed = true
    this.emit('destroyed')
  }
  setWebRTCIPHandlingPolicy = (policy: WebRtcPolicy): void => {
    this.policy = policy
  }
  getWebRTCIPHandlingPolicy = (): WebRtcPolicy => this.policy
}

function getFakeSession(partition: string): FakeSession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session.fromPartition always returns FakeSession from the electron mock above.
  return session.fromPartition(partition) as unknown as FakeSession
}

function attachGuest(partition: string, url: string): FakeGuestWebContents {
  const guest = new FakeGuestWebContents(session.fromPartition(partition), url)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeGuestWebContents models the WebContents surface used by local-browser-webrtc-policy.
  syncLocalBrowserWebRtcPolicyForGuest(guest as unknown as Electron.WebContents)
  return guest
}

describe('local browser WebRTC coalesced probe timeouts and sibling recovery (STA-21765)', () => {
  const cleanups: (() => void)[] = []

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    for (const cleanup of cleanups.splice(0)) {
      cleanup()
    }
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    localSession.setProxyMock.mockReset().mockResolvedValue(undefined)
    localSession.resolveProxyMock.mockReset().mockResolvedValue('DIRECT')
    await applyProxySettingsToSession(localSession, {}, { env: {} }).catch(() => {})
  })

  function queueUrlResolvers(
    localSession: FakeSession,
    targetUrl: string,
    extraHandler?: (url: string) => Promise<string> | undefined
  ): ((value: string) => void)[] {
    const resolvers: ((value: string) => void)[] = []
    localSession.resolveProxyMock.mockImplementation((url: string) => {
      if (url === targetUrl) {
        return new Promise<string>((resolve) => {
          resolvers.push(resolve)
        })
      }
      return extraHandler?.(url) ?? Promise.resolve('DIRECT')
    })
    return resolvers
  }

  it('isolates per-caller baseline timeouts, skips already-default guests in sibling recovery, and fails closed on baseline proxy', async () => {
    vi.useFakeTimers()
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const siblingTab = attachGuest(ORCA_BROWSER_PARTITION, 'https://sibling-21765.example.com/call')
    cleanups.push(() => siblingTab.close())
    await vi.advanceTimersByTimeAsync(0)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('default')

    // 1. tabA starts baseline P1 at t=0; tabB joins P1 at t=4s. At t=5s tabA times out ->
    // siblingTab & tabA fence (STA-21631), while tabB unlocks immediately when P1 resolves DIRECT at t=5.1s.
    let callerBProbeCount = 0
    const baselineResolvers = queueUrlResolvers(localSession, PROXY_PROBE_URL, (url) => {
      if (url === 'https://caller-b.example.com/') {
        callerBProbeCount += 1
        // Only the first probe for caller-b succeeds; any redundant re-probe during sibling recovery would hang.
        return callerBProbeCount === 1 ? Promise.resolve('DIRECT') : new Promise<string>(() => {})
      }
      return undefined
    })

    const tabA = attachGuest(ORCA_BROWSER_PARTITION, 'https://caller-a.example.com/')
    cleanups.push(() => tabA.close())
    await vi.advanceTimersByTimeAsync(4_000)
    const tabB = attachGuest(ORCA_BROWSER_PARTITION, 'https://caller-b.example.com/')
    cleanups.push(() => tabB.close())
    expect(baselineResolvers).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(tabA.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(tabB.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    await vi.advanceTimersByTimeAsync(100)
    baselineResolvers[0]!('DIRECT')
    await vi.advanceTimersByTimeAsync(0)
    expect(tabB.getWebRTCIPHandlingPolicy()).toBe('default')

    // Sibling recovery pass probes fenced siblings without re-probing or re-fencing already-default tabB.
    expect(baselineResolvers).toHaveLength(2)
    baselineResolvers[1]!('DIRECT')
    await vi.advanceTimersByTimeAsync(0)
    expect(callerBProbeCount).toBe(1)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(tabA.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(tabB.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(vi.getTimerCount()).toBe(0)

    // 2. If the sibling-recovery pass's baseline probe returns PROXY, already-default tabD MUST still be fenced.
    const proxiedRecoveryBaselines = queueUrlResolvers(localSession, PROXY_PROBE_URL)
    const tabC = attachGuest(ORCA_BROWSER_PARTITION, 'https://caller-c.example.com/')
    cleanups.push(() => tabC.close())
    await vi.advanceTimersByTimeAsync(4_000)
    const tabD = attachGuest(ORCA_BROWSER_PARTITION, 'https://caller-d.example.com/')
    cleanups.push(() => tabD.close())
    await vi.advanceTimersByTimeAsync(1_000)
    proxiedRecoveryBaselines[0]!('DIRECT')
    await vi.advanceTimersByTimeAsync(0)
    expect(tabD.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(proxiedRecoveryBaselines).toHaveLength(2)

    proxiedRecoveryBaselines[1]!('PROXY sibling-recovery-os-proxy.example:8080')
    await vi.advanceTimersByTimeAsync(0)
    expect(tabD.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('prevents an older baseline probe settling DIRECT from consuming a newer probe recovery registration or breaking live waiter adoption', async () => {
    vi.useFakeTimers()
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const siblingTab = attachGuest(ORCA_BROWSER_PARTITION, 'https://sibling-p1p2.example.com/call')
    cleanups.push(() => siblingTab.close())
    await vi.advanceTimersByTimeAsync(0)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('default')

    const baselineResolvers = queueUrlResolvers(localSession, PROXY_PROBE_URL)

    // P1 started by tabA at t=0; tabA times out at t=5s (P1 now has 0 live waiters).
    const tabA = attachGuest(ORCA_BROWSER_PARTITION, 'https://p1-tab.example.com/')
    cleanups.push(() => tabA.close())
    await vi.advanceTimersByTimeAsync(5_000)
    expect(baselineResolvers).toHaveLength(1)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // P2 started by tabB at t=5.1s; tabC joins P2 at t=9.1s; tabB times out on P2 at t=10.1s.
    await vi.advanceTimersByTimeAsync(100)
    const tabB = attachGuest(ORCA_BROWSER_PARTITION, 'https://p2-tab-b.example.com/')
    cleanups.push(() => tabB.close())
    expect(baselineResolvers).toHaveLength(2)

    await vi.advanceTimersByTimeAsync(4_000)
    const tabC = attachGuest(ORCA_BROWSER_PARTITION, 'https://p2-tab-c.example.com/')
    cleanups.push(() => tabC.close())
    expect(baselineResolvers).toHaveLength(2)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(tabB.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(tabC.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Older P1 settles DIRECT with 0 live waiters: MUST NOT consume P2's recovery or start a session pass.
    await vi.advanceTimersByTimeAsync(50)
    baselineResolvers[0]!('DIRECT')
    await vi.advanceTimersByTimeAsync(0)
    expect(baselineResolvers).toHaveLength(2)

    // P2 settles DIRECT at t=10.2s: live waiter tabC MUST still adopt P2 and unlock immediately!
    await vi.advanceTimersByTimeAsync(50)
    baselineResolvers[1]!('DIRECT')
    await vi.advanceTimersByTimeAsync(0)
    expect(tabC.getWebRTCIPHandlingPolicy()).toBe('default')

    // Sibling recovery recovers siblingTab, tabA, and tabB cleanly with zero leaked timers.
    expect(baselineResolvers).toHaveLength(3)
    baselineResolvers[2]!('DIRECT')
    await vi.advanceTimersByTimeAsync(0)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(tabA.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(tabB.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps superseding focus fail-closed, recovers when all waiters time out, and evicts timed-out non-baseline probes', async () => {
    vi.useFakeTimers()
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const siblingTab = attachGuest(ORCA_BROWSER_PARTITION, 'https://sibling-edge.example.com/call')
    cleanups.push(() => siblingTab.close())
    await vi.advanceTimersByTimeAsync(0)

    // 1. Superseding focus before P1 settles DIRECT keeps coalesced waiter fail-closed.
    const focusBaselines = queueUrlResolvers(localSession, PROXY_PROBE_URL)
    await vi.advanceTimersByTimeAsync(FOCUS_REVERIFY_COOLDOWN_MS)
    const tabA = attachGuest(ORCA_BROWSER_PARTITION, 'https://focus-a.example.com/')
    cleanups.push(() => tabA.close())
    await vi.advanceTimersByTimeAsync(4_000)
    const tabB = attachGuest(ORCA_BROWSER_PARTITION, 'https://focus-b.example.com/')
    cleanups.push(() => tabB.close())
    await vi.advanceTimersByTimeAsync(1_000)

    localSession.resolveProxyMock.mockImplementation((url: string) =>
      url === PROXY_PROBE_URL
        ? Promise.resolve('PROXY superseding-focus.example:8080')
        : Promise.resolve('DIRECT')
    )
    app.emit('browser-window-focus')
    await vi.advanceTimersByTimeAsync(0)
    focusBaselines[0]!('DIRECT')
    await vi.advanceTimersByTimeAsync(0)
    expect(tabB.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    reverifyLocalBrowserWebRtcPolicies()
    await vi.advanceTimersByTimeAsync(0)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('default')

    // 2. When all coalesced baseline waiters time out, late DIRECT settlement still recovers every tab.
    const lateBaselines = queueUrlResolvers(localSession, PROXY_PROBE_URL)
    const tabC = attachGuest(ORCA_BROWSER_PARTITION, 'https://late-c.example.com/')
    cleanups.push(() => tabC.close())
    await vi.advanceTimersByTimeAsync(4_000)
    const tabD = attachGuest(ORCA_BROWSER_PARTITION, 'https://late-d.example.com/')
    cleanups.push(() => tabD.close())
    await vi.advanceTimersByTimeAsync(5_000)
    expect(lateBaselines).toHaveLength(1)
    expect(tabD.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    await vi.advanceTimersByTimeAsync(3_000)
    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    lateBaselines[0]!('DIRECT')
    await vi.advanceTimersByTimeAsync(0)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(tabC.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(tabD.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(vi.getTimerCount()).toBe(0)

    // 3. Timed-out non-baseline probe is evicted for new callers while still settling for existing live waiters.
    const urlResolvers = queueUrlResolvers(localSession, 'https://coalesced-url-21765.example.com/')
    const tabE = attachGuest(ORCA_BROWSER_PARTITION, 'https://coalesced-url-21765.example.com/e')
    cleanups.push(() => tabE.close())
    await vi.advanceTimersByTimeAsync(4_000)
    const tabF = attachGuest(ORCA_BROWSER_PARTITION, 'https://coalesced-url-21765.example.com/f')
    cleanups.push(() => tabF.close())
    await vi.advanceTimersByTimeAsync(0)
    expect(urlResolvers).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(1_050)
    const tabG = attachGuest(ORCA_BROWSER_PARTITION, 'https://coalesced-url-21765.example.com/g')
    cleanups.push(() => tabG.close())
    await vi.advanceTimersByTimeAsync(0)
    expect(tabE.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(urlResolvers).toHaveLength(2)

    urlResolvers[0]!('DIRECT')
    urlResolvers[1]!('DIRECT')
    await vi.advanceTimersByTimeAsync(0)
    expect(tabF.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(tabG.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(vi.getTimerCount()).toBe(0)
  })
})
