import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { app, powerMonitor, session } from 'electron'
import { ORCA_BROWSER_PARTITION } from '../../../../shared/browser/browser-session-partition'
import { PROXY_PROBE_URL } from '../../../network/proxy-policy-resolution'
import { applyProxySettingsToSession } from '../../../network/proxy-settings'
import {
  FOCUS_REVERIFY_COOLDOWN_MS,
  reverifyLocalBrowserWebRtcPolicies,
  syncLocalBrowserWebRtcPolicyForGuest
} from './local-browser-webrtc-policy'
import {
  RESOLVE_PROXY_PASS_TIMEOUT_MS,
  RESOLVE_PROXY_TIMEOUT_MS
} from './local-browser-webrtc-proxy-probe'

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
    session: {
      defaultSession: getSession(''),
      fromPartition: getSession
    },
    webFrameMain: {
      fromId: vi.fn(() => undefined)
    }
  }
})

type WebRtcPolicy = 'default' | 'default_public_interface_only' | 'disable_non_proxied_udp'

class FakeGuestWebContents extends EventEmitter {
  readonly session: Electron.Session
  readonly mainFrame: {
    frameTreeNodeId: number
    url: string
    origin?: string
    isDestroyed: () => boolean
    framesInSubtree?: {
      frameTreeNodeId: number
      url: string
      origin?: string
      isDestroyed: () => boolean
    }[]
  } = {
    frameTreeNodeId: 1,
    url: 'about:blank',
    isDestroyed: () => false
  }
  private destroyed = false
  private loading = false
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
  isLoading = (): boolean => this.loading
  setLoading = (loading: boolean): void => {
    this.loading = loading
  }
  getURL = (): string => this.currentUrl
  setCurrentUrl = (url: string): void => {
    this.currentUrl = url
    this.mainFrame.url = url
  }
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

describe('local browser WebRTC proxy policy hardening (STA-21528, STA-21529)', () => {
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

  it('fails closed when a resolvable HTTP(S) subframe navigation lacks frameTreeNodeId until did-stop-loading (STA-21529)', async () => {
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    localSession.resolveProxyMock.mockImplementation(async (url: string) =>
      url.startsWith('https://proxied-frame.example.com/') ? 'PROXY corp.example:8080' : 'DIRECT'
    )
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const tab = attachGuest(ORCA_BROWSER_PARTITION, 'https://direct.example.com/app')
    cleanups.push(() => tab.close())
    await vi.waitFor(() => expect(tab.getWebRTCIPHandlingPolicy()).toBe('default'))

    // Start a resolvable HTTPS subframe navigation with no numeric frameTreeNodeId.
    localSession.resolveProxyMock.mockClear()
    tab.setLoading(true)
    tab.emit('did-start-navigation', {
      isMainFrame: false,
      isSameDocument: false,
      url: 'https://proxied-frame.example.com/embed',
      frame: { processId: 1, routingId: 42 }
    })
    await Promise.resolve()

    // Must remain fenced pre-commit rather than probing only the old direct frame tree.
    expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(localSession.resolveProxyMock).not.toHaveBeenCalled()

    // Even if did-frame-navigate fires while still loading, overflow fence holds until load settles.
    tab.emit(
      'did-frame-navigate',
      {},
      'https://direct.example.com/unrelated',
      200,
      'OK',
      false,
      1,
      99
    )
    await Promise.resolve()
    expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Once all loads finish cleanly with only direct frames committed, did-stop-loading recovers.
    tab.setLoading(false)
    tab.emit('did-stop-loading')
    await vi.waitFor(() => expect(tab.getWebRTCIPHandlingPolicy()).toBe('default'))
  })

  it('probes only the newly attached guest plus baseline without fencing direct siblings unless baseline turns proxied (STA-21528)', async () => {
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const tab1 = attachGuest(ORCA_BROWSER_PARTITION, 'https://tab-1.example.com/call')
    const tab2 = attachGuest(ORCA_BROWSER_PARTITION, 'https://tab-2.example.com/call')
    const tab3 = attachGuest(ORCA_BROWSER_PARTITION, 'https://tab-3.example.com/call')
    cleanups.push(
      () => tab1.close(),
      () => tab2.close(),
      () => tab3.close()
    )
    await vi.waitFor(() => {
      expect(tab1.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(tab2.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(tab3.getWebRTCIPHandlingPolicy()).toBe('default')
    })

    // Hold probe in flight on 4th tab attach: existing direct tabs must NOT be fenced or re-probed.
    const pending: { url: string; resolve: (value: string) => void }[] = []
    localSession.resolveProxyMock.mockClear()
    localSession.resolveProxyMock.mockImplementation(
      (url: string) =>
        new Promise<string>((resolve) => {
          pending.push({ url, resolve })
        })
    )

    const tab4 = attachGuest(ORCA_BROWSER_PARTITION, 'https://tab-4.example.com/new')
    cleanups.push(() => tab4.close())

    expect(tab4.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(tab1.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(tab2.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(tab3.getWebRTCIPHandlingPolicy()).toBe('default')

    expect(pending.map((entry) => entry.url)).toEqual([PROXY_PROBE_URL])
    pending.shift()!.resolve('DIRECT')
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    expect(pending.map((entry) => entry.url)).toEqual(['https://tab-4.example.com/'])
    pending.shift()!.resolve('DIRECT')
    await vi.waitFor(() => expect(tab4.getWebRTCIPHandlingPolicy()).toBe('default'))

    expect(localSession.resolveProxyMock.mock.calls.map(([url]) => url)).toEqual([
      PROXY_PROBE_URL,
      'https://tab-4.example.com/'
    ])

    // If PROXY_PROBE_URL turns proxied during a new tab attach, ALL tracked guests are fenced immediately.
    localSession.resolveProxyMock.mockResolvedValue('PROXY os-mid-session.example:8080')
    const tab5 = attachGuest(ORCA_BROWSER_PARTITION, 'https://tab-5.example.com/new')
    cleanups.push(() => tab5.close())
    await vi.waitFor(() => {
      expect(tab1.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
      expect(tab2.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
      expect(tab3.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
      expect(tab4.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
      expect(tab5.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    })

    // Once the OS proxy turns off again, a subsequent attach recovers previously baseline-fenced tabs without flicker.
    const tab6PolicyCalls: WebRtcPolicy[] = []
    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    const tab6 = new FakeGuestWebContents(
      session.fromPartition(ORCA_BROWSER_PARTITION),
      'https://tab-6.example.com/new'
    )
    const origSetPolicy = tab6.setWebRTCIPHandlingPolicy
    tab6.setWebRTCIPHandlingPolicy = (policy: WebRtcPolicy): void => {
      tab6PolicyCalls.push(policy)
      origSetPolicy(policy)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeGuestWebContents models the WebContents surface used by local-browser-webrtc-policy.
    syncLocalBrowserWebRtcPolicyForGuest(tab6 as unknown as Electron.WebContents)
    cleanups.push(() => tab6.close())

    await vi.waitFor(() => {
      expect(tab1.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(tab2.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(tab3.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(tab4.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(tab5.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(tab6.getWebRTCIPHandlingPolicy()).toBe('default')
    })
    // tab6 transitions directly from fenced -> default once (no default -> fenced -> default flicker).
    expect(tab6PolicyCalls).toEqual(['disable_non_proxied_udp', 'default'])
  })

  it('coalesces focus bursts into one trailing check, deduplicates shared URLs, and keeps wake/unlock/online immediate (STA-21528)', async () => {
    vi.useFakeTimers()
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const sharedTabs = Array.from({ length: 5 }, (_, idx) =>
      attachGuest(ORCA_BROWSER_PARTITION, `https://shared.example.com/room/${idx}`)
    )
    const otherTab = attachGuest(ORCA_BROWSER_PARTITION, 'https://other.example.com/page')
    cleanups.push(...sharedTabs.map((tab) => () => tab.close()), () => otherTab.close())
    await vi.advanceTimersByTimeAsync(0)
    for (const tab of [...sharedTabs, otherTab]) {
      expect(tab.getWebRTCIPHandlingPolicy()).toBe('default')
    }

    // Leading-edge browser-window-focus runs immediately and deduplicates normalized URLs across all 6 tabs.
    localSession.resolveProxyMock.mockClear()
    app.emit('browser-window-focus')
    for (const tab of [...sharedTabs, otherTab]) {
      expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    }
    await vi.advanceTimersByTimeAsync(0)
    for (const tab of [...sharedTabs, otherTab]) {
      expect(tab.getWebRTCIPHandlingPolicy()).toBe('default')
    }
    expect(localSession.resolveProxyMock.mock.calls.map(([url]) => url).sort()).toEqual(
      [PROXY_PROBE_URL, 'https://other.example.com/', 'https://shared.example.com/'].sort()
    )

    // Rapid focus bursts within cooldown fence synchronously (fail-closed) while coalescing resolveProxy.
    localSession.resolveProxyMock.mockClear()
    localSession.resolveProxyMock.mockResolvedValue('PROXY mid-cooldown.example:8080')
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(200)
      app.emit('browser-window-focus')
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(localSession.resolveProxyMock).not.toHaveBeenCalled()
    for (const tab of [...sharedTabs, otherTab]) {
      expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    }

    // Once the trailing cooldown elapses with NO further focus event, the coalesced pass runs once and catches the proxy.
    await vi.advanceTimersByTimeAsync(FOCUS_REVERIFY_COOLDOWN_MS)
    expect(localSession.resolveProxyMock).toHaveBeenCalledTimes(1)
    expect(localSession.resolveProxyMock).toHaveBeenCalledWith(PROXY_PROBE_URL)
    for (const tab of [...sharedTabs, otherTab]) {
      expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    }

    // Urgent OS/network signals run IMMEDIATELY inside the focus cooldown window and clear pending trailing timers.
    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    powerMonitor.emit('unlock-screen')
    await vi.advanceTimersByTimeAsync(0)
    expect(otherTab.getWebRTCIPHandlingPolicy()).toBe('default')

    // Arm a trailing focus timer inside cooldown, then immediately fire resume: resume cancels the trailing timer.
    localSession.resolveProxyMock.mockClear()
    vi.advanceTimersByTime(100)
    app.emit('browser-window-focus')
    expect(localSession.resolveProxyMock).not.toHaveBeenCalled()

    localSession.resolveProxyMock.mockResolvedValue('PROXY wake.example:8080')
    powerMonitor.emit('resume')
    expect(otherTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    await vi.advanceTimersByTimeAsync(0)

    localSession.resolveProxyMock.mockClear()
    await vi.advanceTimersByTimeAsync(FOCUS_REVERIFY_COOLDOWN_MS)
    expect(localSession.resolveProxyMock).not.toHaveBeenCalled()

    // Online recovery and explicit proxy readiness updates also run immediately.
    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    reverifyLocalBrowserWebRtcPolicies()
    await vi.advanceTimersByTimeAsync(0)
    expect(otherTab.getWebRTCIPHandlingPolicy()).toBe('default')

    localSession.resolveProxyMock.mockResolvedValue('PROXY online.example:8080')
    await applyProxySettingsToSession(localSession, {}, { env: {} })
    await vi.advanceTimersByTimeAsync(0)
    expect(otherTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
  })

  it('re-verifies when focus lands during an in-flight session pass and verifies guests attached mid-pass (STA-21528)', async () => {
    vi.useFakeTimers()
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const tab1 = attachGuest(ORCA_BROWSER_PARTITION, 'https://direct-1.example.com/call')
    cleanups.push(() => tab1.close())
    await vi.advanceTimersByTimeAsync(0)
    expect(tab1.getWebRTCIPHandlingPolicy()).toBe('default')

    // Start a session pass whose per-URL probe stays in flight after baseline resolves DIRECT.
    const pending: { url: string; resolve: (value: string) => void }[] = []
    localSession.resolveProxyMock.mockImplementation(
      (url: string) =>
        new Promise<string>((resolve) => {
          pending.push({ url, resolve })
        })
    )
    app.emit('browser-window-focus')
    expect(pending.map((entry) => entry.url)).toEqual([PROXY_PROBE_URL])
    pending.shift()!.resolve('DIRECT')
    await vi.advanceTimersByTimeAsync(0)
    expect(pending.map((entry) => entry.url)).toEqual(['https://direct-1.example.com/'])

    // Attach tab2 while the session pass is still in flight; tab2 stays fenced until finally runs its probe.
    const tab2 = attachGuest(ORCA_BROWSER_PARTITION, 'https://direct-2.example.com/new')
    cleanups.push(() => tab2.close())
    expect(tab2.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Mid-pass, an OS proxy turns on and a focus event arrives after cooldown has elapsed while still probing.
    vi.advanceTimersByTime(FOCUS_REVERIFY_COOLDOWN_MS)
    localSession.resolveProxyMock.mockResolvedValue('PROXY flipped-mid-pass.example:8080')
    app.emit('browser-window-focus')

    // Resolving the stale first pass URL as DIRECT must NOT unlock tab1 or tab2; the invalidated pass re-runs.
    pending.shift()!.resolve('DIRECT')
    await vi.advanceTimersByTimeAsync(0)
    expect(tab1.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(tab2.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Now test mid-pass guest attach when the session pass finishes cleanly as DIRECT.
    pending.length = 0
    localSession.resolveProxyMock.mockImplementation(
      (url: string) =>
        new Promise<string>((resolve) => {
          pending.push({ url, resolve })
        })
    )
    reverifyLocalBrowserWebRtcPolicies()
    expect(pending.map((entry) => entry.url)).toEqual([PROXY_PROBE_URL])
    pending.shift()!.resolve('DIRECT')
    await vi.advanceTimersByTimeAsync(0)

    const tab3 = attachGuest(ORCA_BROWSER_PARTITION, 'https://direct-3.example.com/mid-pass')
    cleanups.push(() => tab3.close())
    expect(tab3.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Finish the in-flight session pass for tab1/tab2; finally must pick up tab3 and verify it.
    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    for (const item of pending.splice(0)) {
      item.resolve('DIRECT')
    }
    await vi.advanceTimersByTimeAsync(0)

    expect(tab1.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(tab2.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(tab3.getWebRTCIPHandlingPolicy()).toBe('default')
  })

  it('fences verified siblings on 5s attach baseline timeout and recovers when stalled baseline settles direct (STA-21631)', async () => {
    vi.useFakeTimers()
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const siblingTab = attachGuest(ORCA_BROWSER_PARTITION, 'https://sibling.example.com/call')
    cleanups.push(() => siblingTab.close())
    await vi.advanceTimersByTimeAsync(0)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('default')

    // 1. Baseline timeout on a new guest attach stays non-disruptive while in flight,
    // then fails BOTH the attaching guest and verified siblings closed at the 5s timeout.
    let resolveHungBaseline!: (value: string) => void
    localSession.resolveProxyMock.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveHungBaseline = resolve
        })
    )
    const hungAttachTab = attachGuest(ORCA_BROWSER_PARTITION, 'https://hung-attach.example.com/')
    cleanups.push(() => hungAttachTab.close())
    expect(hungAttachTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('default')

    await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_TIMEOUT_MS)
    expect(hungAttachTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // 2. When the stalled baseline later settles DIRECT, a bounded full-session re-verification
    // runs fresh and recovers both tabs without leaving siblings stuck or permissive.
    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    resolveHungBaseline('DIRECT')
    await vi.advanceTimersByTimeAsync(0)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(hungAttachTab.getWebRTCIPHandlingPolicy()).toBe('default')

    // 3. If a stalled baseline instead settles PROXY after timing out, tabs stay fenced.
    let resolveProxiedBaseline!: (value: string) => void
    localSession.resolveProxyMock.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveProxiedBaseline = resolve
        })
    )
    const proxiedAttachTab = attachGuest(
      ORCA_BROWSER_PARTITION,
      'https://proxied-attach.example.com/'
    )
    cleanups.push(() => proxiedAttachTab.close())
    await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_TIMEOUT_MS)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(proxiedAttachTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    localSession.resolveProxyMock.mockClear()
    resolveProxiedBaseline('PROXY os-turned-on.example:8080')
    await vi.advanceTimersByTimeAsync(0)
    expect(localSession.resolveProxyMock).not.toHaveBeenCalled()
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(proxiedAttachTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
  })

  it('caps native baseline admissions, frees active URL slots past timeout while bounding total unsettled calls, and keeps generations monotonic across empty-session prune (STA-21637)', async () => {
    vi.useFakeTimers()
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    // 1. Native baseline admissions are capped at 2 unsettled calls even across repeated timeouts and generations.
    const heldBaselines: ((value: string) => void)[] = []
    localSession.resolveProxyMock.mockClear()
    localSession.resolveProxyMock.mockImplementation((url: string) => {
      if (url === PROXY_PROBE_URL) {
        return new Promise<string>((resolve) => {
          heldBaselines.push(resolve)
        })
      }
      return Promise.resolve('DIRECT')
    })

    const baselineTab = attachGuest(ORCA_BROWSER_PARTITION, 'https://baseline-cap.example.com/')
    cleanups.push(() => baselineTab.close())
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_TIMEOUT_MS)
      reverifyLocalBrowserWebRtcPolicies()
    }
    await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_TIMEOUT_MS)
    expect(heldBaselines).toHaveLength(2)
    expect(baselineTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Settle held baselines and recover cleanly.
    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    for (const resolve of heldBaselines.splice(0)) {
      resolve('DIRECT')
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(baselineTab.getWebRTCIPHandlingPolicy()).toBe('default')
    baselineTab.close()

    // 2. 8 hung non-baseline URL probes release active slots past caller timeout so healthy URLs still succeed,
    // while total unsettled native URL calls remain capped at 16 across passes.
    const eightHungTabs = Array.from({ length: 8 }, (_, idx) =>
      attachGuest(ORCA_BROWSER_PARTITION, `https://hung-wave-${idx}.example.com/page`)
    )
    cleanups.push(...eightHungTabs.map((tab) => () => tab.close()))
    await vi.advanceTimersByTimeAsync(0)

    const heldUrlResolvers: ((value: string) => void)[] = []
    localSession.resolveProxyMock.mockClear()
    localSession.resolveProxyMock.mockImplementation((url: string) => {
      if (url === PROXY_PROBE_URL || url === 'https://healthy-after-timeout.example.com/') {
        return Promise.resolve('DIRECT')
      }
      return new Promise<string>((resolve) => {
        heldUrlResolvers.push(resolve)
      })
    })

    reverifyLocalBrowserWebRtcPolicies()
    await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_TIMEOUT_MS)
    expect(heldUrlResolvers).toHaveLength(8)

    // Healthy tab opens while the 8 hung URL probes are still unsettled past caller timeout: MUST succeed!
    const healthyTab = attachGuest(
      ORCA_BROWSER_PARTITION,
      'https://healthy-after-timeout.example.com/call'
    )
    cleanups.push(() => healthyTab.close())
    await vi.advanceTimersByTimeAsync(0)
    expect(healthyTab.getWebRTCIPHandlingPolicy()).toBe('default')

    // Total unsettled native non-baseline URL calls remain hard-capped at 16 even under 20 more hung URLs + repeat passes.
    const extraHungTabs = Array.from({ length: 20 }, (_, idx) =>
      attachGuest(ORCA_BROWSER_PARTITION, `https://extra-hung-${idx}.example.com/page`)
    )
    cleanups.push(...extraHungTabs.map((tab) => () => tab.close()))
    await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_PASS_TIMEOUT_MS)
    reverifyLocalBrowserWebRtcPolicies()
    await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_PASS_TIMEOUT_MS)
    expect(heldUrlResolvers).toHaveLength(16)

    // Once held native URL calls settle, recovery succeeds immediately.
    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    for (const resolve of heldUrlResolvers.splice(0)) {
      resolve('DIRECT')
    }
    await vi.advanceTimersByTimeAsync(0)
    reverifyLocalBrowserWebRtcPolicies()
    await vi.advanceTimersByTimeAsync(0)
    expect(healthyTab.getWebRTCIPHandlingPolicy()).toBe('default')

    // Close all current guests so the session entry is pruned.
    for (const cleanup of cleanups.splice(0)) {
      cleanup()
    }

    // 2b. A single hung URL retried repeatedly across generations is capped at 2 unsettled native calls
    // so it cannot exhaust the pool for healthy URLs.
    const repeatHungResolvers: ((value: string) => void)[] = []
    localSession.resolveProxyMock.mockClear()
    localSession.resolveProxyMock.mockImplementation((url: string) => {
      if (url === 'https://repeat-hung.example.com/') {
        return new Promise<string>((resolve) => {
          repeatHungResolvers.push(resolve)
        })
      }
      return Promise.resolve('DIRECT')
    })
    const repeatHungTab = attachGuest(ORCA_BROWSER_PARTITION, 'https://repeat-hung.example.com/a')
    cleanups.push(() => repeatHungTab.close())
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_TIMEOUT_MS)
      reverifyLocalBrowserWebRtcPolicies()
    }
    await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_TIMEOUT_MS)
    expect(repeatHungResolvers).toHaveLength(2)
    expect(repeatHungTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    const healthyAlongsideRepeatTab = attachGuest(
      ORCA_BROWSER_PARTITION,
      'https://healthy-alongside.example.com/call'
    )
    cleanups.push(() => healthyAlongsideRepeatTab.close())
    await vi.advanceTimersByTimeAsync(0)
    expect(healthyAlongsideRepeatTab.getWebRTCIPHandlingPolicy()).toBe('default')

    for (const resolve of repeatHungResolvers.splice(0)) {
      resolve('DIRECT')
    }
    await vi.advanceTimersByTimeAsync(0)
    for (const cleanup of cleanups.splice(0)) {
      cleanup()
    }

    // 3. Monotonic generation across empty-session prune: a newly attached guest MUST NOT coalesce
    // onto a stale pre-close pending resolveProxy promise from the previous session entry.
    let resolveStalePreCloseBaseline!: (value: string) => void
    localSession.resolveProxyMock.mockClear()
    localSession.resolveProxyMock.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveStalePreCloseBaseline = resolve
        })
    )
    const closingOnlyTab = attachGuest(
      ORCA_BROWSER_PARTITION,
      'https://reused-session.example.com/'
    )
    expect(resolveStalePreCloseBaseline).toBeTypeOf('function')
    closingOnlyTab.close()

    // OS proxy turns on while session has 0 guests, then a new tab attaches on the same Session.
    localSession.resolveProxyMock.mockResolvedValue('PROXY post-close-os-proxy.example:8080')
    const freshTab = attachGuest(ORCA_BROWSER_PARTITION, 'https://reused-session.example.com/')
    cleanups.push(() => freshTab.close())

    // Resolving the stale pre-close promise as DIRECT must NOT coalesce with or unlock freshTab.
    resolveStalePreCloseBaseline('DIRECT')
    await vi.advanceTimersByTimeAsync(0)
    expect(freshTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(localSession.resolveProxyMock).toHaveBeenCalledTimes(2)
    freshTab.close()

    // 4. A pruned entry's still-running session pass exiting in finally must NOT wipe a newly
    // created entry's baseline recovery callback on the same Session.
    const stalledBaselines: ((value: string) => void)[] = []
    localSession.resolveProxyMock.mockClear()
    localSession.resolveProxyMock.mockImplementation((url: string) => {
      if (url === PROXY_PROBE_URL) {
        return new Promise<string>((resolve) => {
          stalledBaselines.push(resolve)
        })
      }
      return Promise.resolve('DIRECT')
    })

    const oldTab = attachGuest(ORCA_BROWSER_PARTITION, 'https://old-entry.example.com/')
    await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_TIMEOUT_MS)
    reverifyLocalBrowserWebRtcPolicies()
    expect(stalledBaselines).toHaveLength(2)

    // Close oldTab (prunes entry E1 while E1's session pass is still awaiting), then attach newTab (creates E2).
    oldTab.close()
    const newTab = attachGuest(ORCA_BROWSER_PARTITION, 'https://new-entry.example.com/')
    cleanups.push(() => newTab.close())
    expect(newTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Let E1's stale session pass time out and run finally -> must NOT clear E2's recovery callback.
    await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_TIMEOUT_MS)

    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    for (const resolve of stalledBaselines.splice(0)) {
      resolve('DIRECT')
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(newTab.getWebRTCIPHandlingPolicy()).toBe('default')
  })

  it('does not join a retired non-baseline probe after waiter timeout, replaces it safely, and still enforces per-URL cap within the same generation', async () => {
    vi.useFakeTimers()
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const retryUrl = 'https://same-gen-retry.example.com/'
    const urlResolvers: ((value: string) => void)[] = []
    localSession.resolveProxyMock.mockImplementation((url: string) => {
      if (url === PROXY_PROBE_URL) {
        return Promise.resolve('DIRECT')
      }
      if (url === retryUrl) {
        return new Promise<string>((resolve) => {
          urlResolvers.push(resolve)
        })
      }
      return Promise.resolve('DIRECT')
    })

    // 1. tabA starts probe #1 for retryUrl and times out at 5s (retiring probe #1's active slot in the same generation).
    const tabA = attachGuest(ORCA_BROWSER_PARTITION, 'https://same-gen-retry.example.com/a')
    cleanups.push(() => tabA.close())
    await vi.advanceTimersByTimeAsync(0)
    expect(urlResolvers).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_TIMEOUT_MS)
    expect(tabA.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // 2. Same-generation retry on tabB must NOT join retired probe #1; it must dispatch a fresh probe #2.
    const tabB = attachGuest(ORCA_BROWSER_PARTITION, 'https://same-gen-retry.example.com/b')
    cleanups.push(() => tabB.close())
    await vi.advanceTimersByTimeAsync(0)
    expect(urlResolvers).toHaveLength(2)

    // 3. Settling retired probe #1 while probe #2 is still active must NOT remove probe #2 from inFlightByKey:
    // tabC attaches in the same generation and must coalesce onto probe #2 (still 2 total calls).
    const resolveRetiredProbe1 = urlResolvers[0]!
    resolveRetiredProbe1('PROXY retired-stale.example:8080')
    await vi.advanceTimersByTimeAsync(0)

    const tabC = attachGuest(ORCA_BROWSER_PARTITION, 'https://same-gen-retry.example.com/c')
    cleanups.push(() => tabC.close())
    await vi.advanceTimersByTimeAsync(0)
    expect(urlResolvers).toHaveLength(2)

    // Resolving live probe #2 DIRECT unlocks both tabB and tabC.
    urlResolvers[1]!('DIRECT')
    await vi.advanceTimersByTimeAsync(0)
    expect(tabB.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(tabC.getWebRTCIPHandlingPolicy()).toBe('default')

    // 4. If 2 same-generation probes for the same URL both time out and remain unsettled,
    // a 3rd same-generation retry must respect MAX_UNSETTLED_PROBES_PER_URL = 2 and fail closed.
    urlResolvers.length = 0
    const tabD = attachGuest(ORCA_BROWSER_PARTITION, 'https://same-gen-retry.example.com/d')
    cleanups.push(() => tabD.close())
    await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_TIMEOUT_MS)
    expect(urlResolvers).toHaveLength(1)

    const tabE = attachGuest(ORCA_BROWSER_PARTITION, 'https://same-gen-retry.example.com/e')
    cleanups.push(() => tabE.close())
    await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_TIMEOUT_MS)
    expect(urlResolvers).toHaveLength(2)

    const tabF = attachGuest(ORCA_BROWSER_PARTITION, 'https://same-gen-retry.example.com/f')
    cleanups.push(() => tabF.close())
    await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_TIMEOUT_MS)
    expect(urlResolvers).toHaveLength(2)
    expect(tabF.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    for (const resolve of urlResolvers.splice(0)) {
      resolve('DIRECT')
    }
    await vi.advanceTimersByTimeAsync(0)
  })

  it('checks baseline on about:blank attach and preserves non-DIRECT baseline even if the initiating guest closes mid-probe', async () => {
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const directSibling = attachGuest(ORCA_BROWSER_PARTITION, 'https://direct-sibling.example.com/')
    cleanups.push(() => directSibling.close())
    await vi.waitFor(() => expect(directSibling.getWebRTCIPHandlingPolicy()).toBe('default'))

    // 1. Attaching about:blank when baseline is DIRECT keeps blankTab fenced and sibling at default.
    const blankDirect = attachGuest(ORCA_BROWSER_PARTITION, 'about:blank')
    cleanups.push(() => blankDirect.close())
    await vi.waitFor(() =>
      expect(localSession.resolveProxyMock).toHaveBeenCalledWith(PROXY_PROBE_URL)
    )
    expect(blankDirect.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(directSibling.getWebRTCIPHandlingPolicy()).toBe('default')

    // 2. Attaching about:blank after OS proxy turns on MUST still probe baseline and fence verified siblings.
    localSession.resolveProxyMock.mockClear()
    localSession.resolveProxyMock.mockResolvedValue('PROXY os-on-blank.example:8080')
    const blankProxied = attachGuest(ORCA_BROWSER_PARTITION, 'about:blank')
    cleanups.push(() => blankProxied.close())
    await vi.waitFor(() => {
      expect(directSibling.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    })
    expect(blankProxied.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Recover sibling to default before testing mid-probe guest close.
    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    reverifyLocalBrowserWebRtcPolicies()
    await vi.waitFor(() => expect(directSibling.getWebRTCIPHandlingPolicy()).toBe('default'))

    // 3. New guest closes while its baseline lookup is still pending; non-DIRECT answer MUST still fence surviving sibling.
    let resolvePendingBaseline: ((value: string) => void) | undefined
    localSession.resolveProxyMock.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolvePendingBaseline = resolve
        })
    )
    const closingGuest = attachGuest(ORCA_BROWSER_PARTITION, 'https://closing-tab.example.com/')
    expect(resolvePendingBaseline).toBeTypeOf('function')
    closingGuest.close()

    resolvePendingBaseline!('PROXY closed-guest-detected.example:8080')
    await vi.waitFor(() => {
      expect(directSibling.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    })
  })

  it('deduplicates concurrent in-flight resolveProxy calls for the same URL within a session generation', async () => {
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const pending: { url: string; resolve: (value: string) => void }[] = []
    localSession.resolveProxyMock.mockClear()
    localSession.resolveProxyMock.mockImplementation(
      (url: string) =>
        new Promise<string>((resolve) => {
          pending.push({ url, resolve })
        })
    )

    const tabA = attachGuest(ORCA_BROWSER_PARTITION, 'https://dedupe.example.com/a')
    const tabB = attachGuest(ORCA_BROWSER_PARTITION, 'https://dedupe.example.com/b')
    cleanups.push(
      () => tabA.close(),
      () => tabB.close()
    )

    // Both concurrent attaches share ONE native baseline call.
    expect(pending.map((entry) => entry.url)).toEqual([PROXY_PROBE_URL])
    pending.shift()!.resolve('DIRECT')

    // Both concurrent attaches share ONE native origin call for https://dedupe.example.com/.
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    expect(pending.map((entry) => entry.url)).toEqual(['https://dedupe.example.com/'])
    pending.shift()!.resolve('DIRECT')

    await vi.waitFor(() => {
      expect(tabA.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(tabB.getWebRTCIPHandlingPolicy()).toBe('default')
    })
    expect(localSession.resolveProxyMock.mock.calls.map(([url]) => url)).toEqual([
      PROXY_PROBE_URL,
      'https://dedupe.example.com/'
    ])
  })

  it('gives coalesced baseline and URL callers independent timeouts without sharing timeout failure or leaking timers (STA-21765)', async () => {
    vi.useFakeTimers()
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const siblingTab = attachGuest(ORCA_BROWSER_PARTITION, 'https://sibling-21765.example.com/call')
    cleanups.push(() => siblingTab.close())
    await vi.advanceTimersByTimeAsync(0)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('default')

    const queueUrlResolvers = (targetUrl: string): ((value: string) => void)[] => {
      const resolvers: ((value: string) => void)[] = []
      localSession.resolveProxyMock.mockImplementation((url: string) =>
        url === targetUrl
          ? new Promise<string>((resolve) => {
              resolvers.push(resolve)
            })
          : Promise.resolve('DIRECT')
      )
      return resolvers
    }

    // 1. tabA starts baseline P1 at t=0; tabB joins P1 at t=4s. At t=5s tabA times out ->
    // siblingTab & tabA fence (STA-21631), while tabB unlocks immediately when P1 resolves DIRECT at t=5.1s.
    const baselineResolvers = queueUrlResolvers(PROXY_PROBE_URL)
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

    expect(baselineResolvers).toHaveLength(2)
    baselineResolvers[1]!('DIRECT')
    await vi.advanceTimersByTimeAsync(0)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(tabA.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(vi.getTimerCount()).toBe(0)

    // 2. A superseding focus event before P1 settles DIRECT keeps tabD fail-closed.
    const focusBaselines = queueUrlResolvers(PROXY_PROBE_URL)
    await vi.advanceTimersByTimeAsync(FOCUS_REVERIFY_COOLDOWN_MS)
    const tabC = attachGuest(ORCA_BROWSER_PARTITION, 'https://caller-c.example.com/')
    cleanups.push(() => tabC.close())
    await vi.advanceTimersByTimeAsync(4_000)
    const tabD = attachGuest(ORCA_BROWSER_PARTITION, 'https://caller-d.example.com/')
    cleanups.push(() => tabD.close())
    expect(focusBaselines).toHaveLength(1)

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
    expect(tabD.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    reverifyLocalBrowserWebRtcPolicies()
    await vi.advanceTimersByTimeAsync(0)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('default')

    // 3. When ALL coalesced baseline waiters time out (tabE at t=5s, tabF at t=9s),
    // late DIRECT settlement at t=12s still recovers every tab cleanly with zero timers left.
    const lateBaselines = queueUrlResolvers(PROXY_PROBE_URL)
    const tabE = attachGuest(ORCA_BROWSER_PARTITION, 'https://caller-e.example.com/')
    cleanups.push(() => tabE.close())
    await vi.advanceTimersByTimeAsync(4_000)
    const tabF = attachGuest(ORCA_BROWSER_PARTITION, 'https://caller-f.example.com/')
    cleanups.push(() => tabF.close())
    expect(lateBaselines).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(5_000)
    expect(lateBaselines).toHaveLength(1)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(tabF.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    await vi.advanceTimersByTimeAsync(3_000)
    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    lateBaselines[0]!('DIRECT')
    await vi.advanceTimersByTimeAsync(0)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(tabE.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(tabF.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(vi.getTimerCount()).toBe(0)

    // 4. Non-baseline coalesced URL probe: after tabG times out while tabH is waiting,
    // tabI dispatches a fresh probe instead of joining timed-out U1, while tabH still succeeds on U1.
    const urlResolvers = queueUrlResolvers('https://coalesced-url-21765.example.com/')
    const tabG = attachGuest(ORCA_BROWSER_PARTITION, 'https://coalesced-url-21765.example.com/g')
    cleanups.push(() => tabG.close())
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(4_000)
    const tabH = attachGuest(ORCA_BROWSER_PARTITION, 'https://coalesced-url-21765.example.com/h')
    cleanups.push(() => tabH.close())
    await vi.advanceTimersByTimeAsync(0)
    expect(urlResolvers).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(1_050)
    const tabI = attachGuest(ORCA_BROWSER_PARTITION, 'https://coalesced-url-21765.example.com/i')
    cleanups.push(() => tabI.close())
    await vi.advanceTimersByTimeAsync(0)
    expect(tabG.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(urlResolvers).toHaveLength(2)

    urlResolvers[0]!('DIRECT')
    urlResolvers[1]!('DIRECT')
    await vi.advanceTimersByTimeAsync(0)
    expect(tabH.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(tabI.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(vi.getTimerCount()).toBe(0)
  })
})
