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

function createFakeScreencastGuest() {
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
  viewport: BrowserScreencastViewport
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
})
