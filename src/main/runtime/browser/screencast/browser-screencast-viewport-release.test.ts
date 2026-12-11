import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { startBrowserScreencast } from '../../../browser/cdp/screencast/browser-screencast-stream'
import type {
  BrowserScreencastFrameBudget,
  BrowserScreencastViewport
} from '../../../browser/cdp/screencast/browser-screencast-stream-types'
import { hasScreencastViewportSize } from './browser-screencast-budget'
import type {
  ActiveBrowserScreencastPage,
  ActiveBrowserScreencastSubscriber
} from './browser-screencast-contracts'
import { INITIAL_SCREENCAST_SUBSCRIBER_DELIVERY } from './browser-screencast-ghost-subscriber-eviction'
import {
  createScreencastLane,
  joinScreencastLane,
  leaveScreencastPage,
  screencastLaneViewers
} from './browser-screencast-page-lanes'

const TINY_JPEG_BASE64 = Buffer.from([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff,
  0xd9
]).toString('base64')

type RecordedCdpCommand = {
  method: string
  params: Record<string, unknown> | undefined
  sessionId: string | undefined
}

function createFakeScreencastGuest(onCommand?: (method: string) => void) {
  const commands: RecordedCdpCommand[] = []
  const emitter = new EventEmitter()
  let attached = false
  let nextSessionId = 0

  const dbg = Object.assign(emitter, {
    attach: () => {
      attached = true
    },
    detach: () => {
      attached = false
    },
    isAttached: () => attached,
    sendCommand: async (
      method: string,
      params?: Record<string, unknown>,
      sessionId?: string
    ): Promise<unknown> => {
      commands.push({ method, params, sessionId })
      onCommand?.(method)
      if (method === 'Target.getTargetInfo') {
        return { targetInfo: { targetId: 'target-1' } }
      }
      if (method === 'Target.attachToTarget') {
        return { sessionId: `lane-session-${++nextSessionId}` }
      }
      if (method === 'Page.captureScreenshot') {
        return { data: TINY_JPEG_BASE64 }
      }
      return {}
    }
  })

  const fakeGuest = {
    id: 42,
    debugger: dbg,
    isDestroyed: () => false,
    isCrashed: () => false,
    isOffscreen: () => false,
    getType: () => 'webview',
    getZoomFactor: () => 1
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the WebContents subset read by startBrowserScreencast.
  const webContents = fakeGuest as unknown as WebContents

  return { webContents, commands }
}

function makeSubscriber(
  viewport: BrowserScreencastViewport,
  budget: BrowserScreencastFrameBudget,
  lane: ActiveBrowserScreencastPage['lanes'][number],
  frames: Uint8Array[]
): ActiveBrowserScreencastSubscriber {
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  return {
    sendBinary: (bytes) => {
      frames.push(bytes)
      return true
    },
    done,
    resolveDone,
    viewport,
    budget,
    lane,
    pendingFrame: null,
    pendingFrameRetry: null,
    delivery: INITIAL_SCREENCAST_SUBSCRIBER_DELIVERY,
    frameCredit: null,
    pointerEvents: false,
    contextMenus: false,
    stopViewerEvents: null
  }
}

const MOBILE_VIEWPORT: BrowserScreencastViewport = {
  viewportWidth: 390,
  viewportHeight: 844,
  deviceScaleFactor: 2,
  mobile: true
}

const SIZELESS_VIEWPORT: BrowserScreencastViewport = {
  viewportWidth: undefined,
  viewportHeight: undefined,
  deviceScaleFactor: undefined,
  mobile: false
}

const PHONE_BUDGET: BrowserScreencastFrameBudget = {
  quality: 72,
  maxWidth: 780,
  maxHeight: 1688,
  everyNthFrame: 1,
  minFrameIntervalMs: 100
}

const DESKTOP_BUDGET: BrowserScreencastFrameBudget = {
  quality: 72,
  maxWidth: 1440,
  maxHeight: 900,
  everyNthFrame: 1,
  minFrameIntervalMs: 50
}

function startPageScreencast(
  webContents: WebContents,
  budget: BrowserScreencastFrameBudget,
  viewport: BrowserScreencastViewport,
  setHostViewport?: (size: { width: number; height: number } | null) => Promise<boolean | void>
) {
  const firstLaneViewers = new Set<string>()
  const subscribers = new Map<string, ActiveBrowserScreencastSubscriber>()
  const pendingPage: Omit<ActiveBrowserScreencastPage, 'started'> = {
    format: 'jpeg',
    session: null,
    stopping: false,
    subscribers,
    viewportOwnerSubscriptionId: null,
    lanes: [],
    pointer: () => ({ cursor: 'default', targetUrl: '' })
  }
  const started = startBrowserScreencast(webContents, {
    format: 'jpeg',
    ...budget,
    ...viewport,
    holdPaint: () => () => {},
    ...(setHostViewport ? { setHostViewport } : {}),
    ...screencastLaneViewers(pendingPage, firstLaneViewers)
  })
  const firstLane = createScreencastLane(
    started.then((session) => session.firstLane),
    firstLaneViewers,
    budget
  )
  pendingPage.lanes.push(firstLane)
  const page: ActiveBrowserScreencastPage = Object.assign(pendingPage, { started })
  return { page, firstLane, started }
}

describe('leaveScreencastPage viewport emulation release', () => {
  it('clears mobile device metrics when the last sized owner leaves and sizeless viewers remain', async () => {
    const { webContents, commands } = createFakeScreencastGuest()
    const { page, firstLane, started } = startPageScreencast(
      webContents,
      PHONE_BUDGET,
      MOBILE_VIEWPORT
    )

    const phoneFrames: Uint8Array[] = []
    page.subscribers.set(
      'phone-mobile',
      makeSubscriber(MOBILE_VIEWPORT, PHONE_BUDGET, firstLane, phoneFrames)
    )
    firstLane.subscriptionIds.add('phone-mobile')
    if (hasScreencastViewportSize(MOBILE_VIEWPORT)) {
      page.viewportOwnerSubscriptionId = 'phone-mobile'
    }

    const session = await started
    page.session = session

    // A sizeless viewer joins on a second lane (e.g. another phone in Desktop site mode).
    const desktopLane = joinScreencastLane(page, DESKTOP_BUDGET, (viewers) =>
      screencastLaneViewers(page, viewers)
    )
    const desktopFrames: Uint8Array[] = []
    page.subscribers.set(
      'sizeless-viewer',
      makeSubscriber(SIZELESS_VIEWPORT, DESKTOP_BUDGET, desktopLane, desktopFrames)
    )
    desktopLane.subscriptionIds.add('sizeless-viewer')
    await desktopLane.opened

    expect(commands.some((cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride')).toBe(true)
    const clearedBeforeLeave = commands.filter(
      (cmd) => cmd.method === 'Emulation.clearDeviceMetricsOverride'
    ).length
    expect(clearedBeforeLeave).toBe(0)

    const framesBeforeLeave = desktopFrames.length
    // Switching the phone to Desktop site disconnects the sized mobile owner while the sizeless viewer stays attached.
    leaveScreencastPage(page, 'phone-mobile', session)

    expect(page.viewportOwnerSubscriptionId).toBeNull()
    expect(page.stopping).toBe(false)

    await vi.waitFor(() => {
      expect(
        commands.filter((cmd) => cmd.method === 'Emulation.clearDeviceMetricsOverride').length
      ).toBeGreaterThan(0)
      expect(desktopFrames.length).toBeGreaterThan(framesBeforeLeave)
    })

    const lastScreenshot = commands.findLast((cmd) => cmd.method === 'Page.captureScreenshot')
    expect(lastScreenshot?.params?.clip).toBeUndefined()

    leaveScreencastPage(page, 'sizeless-viewer', session)
    await session.done
  })

  it('hands off emulation to a remaining sized viewer without clearing device metrics', async () => {
    const { webContents, commands } = createFakeScreencastGuest()
    const { page, firstLane, started } = startPageScreencast(
      webContents,
      PHONE_BUDGET,
      MOBILE_VIEWPORT
    )

    const fallbackViewport: BrowserScreencastViewport = {
      viewportWidth: 430,
      viewportHeight: 932,
      deviceScaleFactor: 2,
      mobile: true
    }
    page.subscribers.set('phone-a', makeSubscriber(fallbackViewport, PHONE_BUDGET, firstLane, []))
    firstLane.subscriptionIds.add('phone-a')
    page.subscribers.set('phone-b', makeSubscriber(MOBILE_VIEWPORT, PHONE_BUDGET, firstLane, []))
    firstLane.subscriptionIds.add('phone-b')
    page.viewportOwnerSubscriptionId = 'phone-b'

    const session = await started
    page.session = session

    leaveScreencastPage(page, 'phone-b', session)
    expect(page.viewportOwnerSubscriptionId).toBe('phone-a')

    await vi.waitFor(() => {
      const lastMetrics = commands.findLast(
        (cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride'
      )
      expect(lastMetrics?.params).toMatchObject({
        width: 430,
        height: 932,
        deviceScaleFactor: 2,
        mobile: true
      })
    })
    expect(commands.filter((cmd) => cmd.method === 'Emulation.clearDeviceMetricsOverride')).toEqual(
      []
    )

    leaveScreencastPage(page, 'phone-a', session)
    await session.done
  })

  it('sizes the embedder webview box before applying metrics, updates on handoff, and clears on sizeless revert', async () => {
    const hostEvents: ({ width: number; height: number } | null)[] = []
    const order: string[] = []
    const { webContents, commands } = createFakeScreencastGuest((method) => {
      if (
        method === 'Emulation.setDeviceMetricsOverride' ||
        method === 'Emulation.clearDeviceMetricsOverride'
      ) {
        order.push(method)
      }
    })

    const ipadViewport: BrowserScreencastViewport = {
      viewportWidth: 1200,
      viewportHeight: 800,
      deviceScaleFactor: 1,
      mobile: false
    }
    const { page, firstLane, started } = startPageScreencast(
      webContents,
      DESKTOP_BUDGET,
      ipadViewport,
      async (size) => {
        hostEvents.push(size)
        order.push(size ? `host:${size.width}x${size.height}` : 'host:clear')
      }
    )
    page.subscribers.set('ipad', makeSubscriber(ipadViewport, DESKTOP_BUDGET, firstLane, []))
    firstLane.subscriptionIds.add('ipad')
    page.viewportOwnerSubscriptionId = 'ipad'
    const session = await started
    page.session = session

    expect(order.slice(0, 2)).toEqual(['host:1200x800', 'Emulation.setDeviceMetricsOverride'])
    expect(
      commands.findLast((c) => c.method === 'Emulation.setDeviceMetricsOverride')?.params
    ).toMatchObject({
      width: 1200,
      height: 800,
      mobile: false
    })

    page.subscribers.set('phone', makeSubscriber(MOBILE_VIEWPORT, PHONE_BUDGET, firstLane, []))
    firstLane.subscriptionIds.add('phone')
    page.subscribers.set(
      'sizeless',
      makeSubscriber(SIZELESS_VIEWPORT, DESKTOP_BUDGET, firstLane, [])
    )
    firstLane.subscriptionIds.add('sizeless')

    leaveScreencastPage(page, 'ipad', session)
    await vi.waitFor(() => expect(hostEvents).toContainEqual({ width: 390, height: 844 }))

    leaveScreencastPage(page, 'phone', session)
    await vi.waitFor(() => expect(hostEvents.at(-1)).toBeNull())
    expect(order.lastIndexOf('Emulation.clearDeviceMetricsOverride')).toBeLessThan(
      order.lastIndexOf('host:clear')
    )

    leaveScreencastPage(page, 'sizeless', session)
    await session.done
  })

  it('clears the host box without applying metrics if the stream stops during an in-flight resize', async () => {
    const hostEvents: ({ width: number; height: number } | null)[] = []
    let releaseResize!: () => void
    const pendingResize = new Promise<void>((resolve) => {
      releaseResize = resolve
    })
    const { webContents, commands } = createFakeScreencastGuest()
    const ipadViewport: BrowserScreencastViewport = {
      viewportWidth: 1200,
      viewportHeight: 800,
      deviceScaleFactor: 1,
      mobile: false
    }
    const { page, firstLane, started } = startPageScreencast(
      webContents,
      DESKTOP_BUDGET,
      ipadViewport,
      async (size) => {
        hostEvents.push(size)
        if (size?.width === 1400) {
          await pendingResize
        }
      }
    )
    page.subscribers.set('ipad', makeSubscriber(ipadViewport, DESKTOP_BUDGET, firstLane, []))
    firstLane.subscriptionIds.add('ipad')
    const session = await started
    page.session = session

    // Trigger an in-flight resize, then stop the session before the renderer ack arrives.
    const pendingUpdate = session.updateViewport({
      viewportWidth: 1400,
      viewportHeight: 900,
      mobile: false
    })
    await vi.waitFor(() => expect(hostEvents).toContainEqual({ width: 1400, height: 900 }))
    const metricsBeforeStop = commands.filter(
      (c) => c.method === 'Emulation.setDeviceMetricsOverride'
    ).length

    session.stop()
    releaseResize()
    await Promise.all([pendingUpdate, session.done])

    expect(commands.filter((c) => c.method === 'Emulation.setDeviceMetricsOverride').length).toBe(
      metricsBeforeStop
    )
    expect(hostEvents.at(-1)).toBeNull()
  })

  it('clamps cleanly without looping when setHostViewport cannot deliver a resize', async () => {
    const hostAttempts: ({ width: number; height: number } | null)[] = []
    const { webContents, commands } = createFakeScreencastGuest()
    const ipadViewport: BrowserScreencastViewport = {
      viewportWidth: 1200,
      viewportHeight: 800,
      deviceScaleFactor: 1,
      mobile: false
    }
    const { page, firstLane, started } = startPageScreencast(
      webContents,
      DESKTOP_BUDGET,
      ipadViewport,
      async (size) => {
        hostAttempts.push(size)
        return false
      }
    )
    const frames: Uint8Array[] = []
    page.subscribers.set('ipad', makeSubscriber(ipadViewport, DESKTOP_BUDGET, firstLane, frames))
    firstLane.subscriptionIds.add('ipad')
    const session = await started
    page.session = session

    // Simulate Chromium reporting a smaller embedder view (800x600) on the first screencast frame.
    const laneSessionId = commands.find((c) => c.method === 'Page.startScreencast')?.sessionId
    webContents.debugger.emit(
      'message',
      {},
      'Page.screencastFrame',
      {
        data: TINY_JPEG_BASE64,
        sessionId: 1,
        metadata: {
          offsetTop: 0,
          pageScaleFactor: 1,
          deviceWidth: 800,
          deviceHeight: 600,
          scrollOffsetX: 0,
          scrollOffsetY: 0
        }
      },
      laneSessionId
    )

    await vi.waitFor(() => {
      const lastMetrics = commands.findLast(
        (c) => c.method === 'Emulation.setDeviceMetricsOverride'
      )
      expect(lastMetrics?.params).toMatchObject({ width: 800, height: 600, mobile: false })
    })
    // Host resize was attempted only once for 1200x800 and NOT retried on clamp.
    expect(hostAttempts.filter((entry) => entry !== null)).toEqual([{ width: 1200, height: 800 }])

    session.stop()
    await session.done
  })

  it('awaits a superseding host resize in order without letting stale frames clamp it', async () => {
    const order: string[] = []
    let resolveFirst!: () => void
    let resolveSecond!: () => void
    const firstGate = new Promise<void>((r) => {
      resolveFirst = r
    })
    const secondGate = new Promise<void>((r) => {
      resolveSecond = r
    })
    const { webContents, commands } = createFakeScreencastGuest((method) => {
      if (method === 'Emulation.setDeviceMetricsOverride') {
        const last = commands.at(-1)?.params
        order.push(`cdp:${String(last?.width)}x${String(last?.height)}`)
      }
    })
    const ipadViewport: BrowserScreencastViewport = {
      viewportWidth: 1200,
      viewportHeight: 800,
      deviceScaleFactor: 1,
      mobile: false
    }
    const { page, firstLane, started } = startPageScreencast(
      webContents,
      DESKTOP_BUDGET,
      ipadViewport,
      async (size) => {
        if (!size) {
          return true
        }
        order.push(`host-start:${size.width}x${size.height}`)
        if (size.width === 1400) {
          await firstGate
        } else if (size.width === 1600) {
          await secondGate
        }
        order.push(`host-done:${size.width}x${size.height}`)
        return true
      }
    )
    page.subscribers.set('ipad', makeSubscriber(ipadViewport, DESKTOP_BUDGET, firstLane, []))
    firstLane.subscriptionIds.add('ipad')
    const session = await started
    page.session = session

    const first = session.updateViewport({
      viewportWidth: 1400,
      viewportHeight: 900,
      mobile: false
    })
    await vi.waitFor(() => expect(order).toContain('host-start:1400x900'))

    const second = session.updateViewport({
      viewportWidth: 1600,
      viewportHeight: 1000,
      mobile: false
    })
    resolveFirst()
    await vi.waitFor(() => expect(order).toContain('host-start:1600x1000'))

    // While 1600x1000 host resize is still awaiting, a stale 1400x900 frame must be dropped, not clamp to 1400.
    const laneSessionId = commands.find((c) => c.method === 'Page.startScreencast')?.sessionId
    webContents.debugger.emit(
      'message',
      {},
      'Page.screencastFrame',
      {
        data: TINY_JPEG_BASE64,
        sessionId: 2,
        metadata: {
          offsetTop: 0,
          pageScaleFactor: 1,
          deviceWidth: 1400,
          deviceHeight: 900,
          scrollOffsetX: 0,
          scrollOffsetY: 0
        }
      },
      laneSessionId
    )

    expect(order).not.toContain('cdp:1600x1000')
    resolveSecond()
    await Promise.all([first, second])

    expect(order.indexOf('host-done:1600x1000')).toBeGreaterThan(-1)
    expect(order.indexOf('host-done:1600x1000')).toBeLessThan(order.indexOf('cdp:1600x1000'))
    expect(
      commands.findLast((c) => c.method === 'Emulation.setDeviceMetricsOverride')?.params
    ).toMatchObject({
      width: 1600,
      height: 1000,
      mobile: false
    })

    session.stop()
    await session.done
  })
})
