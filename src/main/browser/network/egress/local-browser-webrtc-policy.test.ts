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

    // Rapid focus bursts within cooldown do NOT immediately fence or fan out resolveProxy.
    localSession.resolveProxyMock.mockClear()
    localSession.resolveProxyMock.mockResolvedValue('PROXY mid-cooldown.example:8080')
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(200)
      app.emit('browser-window-focus')
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(localSession.resolveProxyMock).not.toHaveBeenCalled()
    for (const tab of [...sharedTabs, otherTab]) {
      expect(tab.getWebRTCIPHandlingPolicy()).toBe('default')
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

  it('bounds resolveProxy per-call and pass-level timeouts fail-closed without dropping direct siblings on transient attach timeout (STA-21528)', async () => {
    vi.useFakeTimers()
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const siblingTab = attachGuest(ORCA_BROWSER_PARTITION, 'https://sibling.example.com/call')
    cleanups.push(() => siblingTab.close())
    await vi.advanceTimersByTimeAsync(0)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('default')

    // 1. Transient baseline timeout on a new guest attach fails ONLY the attaching guest closed (sibling stays default).
    localSession.resolveProxyMock.mockImplementation(() => new Promise<string>(() => {}))
    const hungAttachTab = attachGuest(ORCA_BROWSER_PARTITION, 'https://hung-attach.example.com/')
    cleanups.push(() => hungAttachTab.close())
    expect(hungAttachTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('default')

    await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_TIMEOUT_MS)
    expect(hungAttachTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('default')

    // Resolver recovers: hungAttachTab's probing lock was released so a new navigation recovers cleanly.
    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    hungAttachTab.setCurrentUrl('https://direct.example.com/recovered')
    hungAttachTab.emit('did-navigate', {}, 'https://direct.example.com/recovered')
    await vi.advanceTimersByTimeAsync(0)
    expect(hungAttachTab.getWebRTCIPHandlingPolicy()).toBe('default')

    // 2. Pass-level deadline caps a session pass with 20 hung URLs to RESOLVE_PROXY_PASS_TIMEOUT_MS,
    // and the per-session native limiter caps unsettled native URL calls at 8 without piling up expired batches.
    const heavyTabs = Array.from({ length: 20 }, (_, idx) =>
      attachGuest(ORCA_BROWSER_PARTITION, `https://slow-${idx}.example.com/page`)
    )
    cleanups.push(...heavyTabs.map((tab) => () => tab.close()))
    await vi.advanceTimersByTimeAsync(0)

    const heldUrlResolvers: ((value: string) => void)[] = []
    localSession.resolveProxyMock.mockClear()
    localSession.resolveProxyMock.mockImplementation((url: string) => {
      if (url === PROXY_PROBE_URL) {
        return Promise.resolve('DIRECT')
      }
      return new Promise<string>((resolve) => {
        heldUrlResolvers.push(resolve)
      })
    })
    reverifyLocalBrowserWebRtcPolicies()
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_PASS_TIMEOUT_MS)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    // Only 8 native URL resolveProxy calls were dispatched; the remaining 12 expired in queue without piling up.
    const urlCallsBeforeRecovery = localSession.resolveProxyMock.mock.calls
      .map(([url]) => url)
      .filter((url) => url !== PROXY_PROBE_URL)
    expect(urlCallsBeforeRecovery).toHaveLength(8)

    // Starting another pass while those 8 native calls are still unsettled must NOT dispatch more URL calls.
    reverifyLocalBrowserWebRtcPolicies()
    await vi.advanceTimersByTimeAsync(RESOLVE_PROXY_PASS_TIMEOUT_MS)
    const urlCallsWhileStillSaturated = localSession.resolveProxyMock.mock.calls
      .map(([url]) => url)
      .filter((url) => url !== PROXY_PROBE_URL)
    expect(urlCallsWhileStillSaturated).toHaveLength(8)

    // Once the 8 held native calls settle and the resolver recovers, verification immediately succeeds.
    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    for (const resolve of heldUrlResolvers.splice(0)) {
      resolve('DIRECT')
    }
    await vi.advanceTimersByTimeAsync(0)
    reverifyLocalBrowserWebRtcPolicies()
    await vi.advanceTimersByTimeAsync(0)
    expect(siblingTab.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(heavyTabs[0].getWebRTCIPHandlingPolicy()).toBe('default')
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
})
