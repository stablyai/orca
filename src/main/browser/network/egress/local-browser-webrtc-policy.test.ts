import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { session } from 'electron'
import { ORCA_BROWSER_PARTITION } from '../../../../shared/browser/browser-session-partition'
import { PROXY_PROBE_URL } from '../../../network/proxy-policy-resolution'
import { applyProxySettingsToSession } from '../../../network/proxy-settings'
import {
  reverifyLocalBrowserWebRtcPolicies,
  syncLocalBrowserWebRtcPolicyForGuest
} from './local-browser-webrtc-policy'
import { RESOLVE_PROXY_TIMEOUT_MS } from './local-browser-webrtc-proxy-probe'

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
})
