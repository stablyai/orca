import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { encodeBrowserScreencastUpdateViewport } from '../../../../shared/browser/screencast/browser-screencast-protocol'
import type { BrowserScreencastResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { startBrowserScreencast } from '../../../browser/cdp/screencast/browser-screencast-stream'
import type {
  BrowserScreencastFrameBudget,
  BrowserScreencastViewport
} from '../../../browser/cdp/screencast/browser-screencast-stream-types'
import { attachScreencastBinaryControl } from './browser-screencast-binary-control'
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

type Deferred<T = void> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createFakeScreencastGuest(hooks?: {
  onSendCommand?: (
    method: string,
    params: Record<string, unknown> | undefined,
    sessionId: string | undefined
  ) => Promise<unknown> | undefined
}) {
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
      const override = hooks?.onSendCommand?.(method, params, sessionId)
      if (override !== undefined) {
        return override
      }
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
    id: 77,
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

const DESKTOP_VIEWPORT: BrowserScreencastViewport = {
  viewportWidth: 800,
  viewportHeight: 600,
  deviceScaleFactor: 1,
  mobile: false
}

const DESKTOP_BUDGET: BrowserScreencastFrameBudget = {
  quality: 70,
  maxWidth: 3840,
  maxHeight: 2160,
  everyNthFrame: 1,
  minFrameIntervalMs: 16
}

const SECOND_LANE_BUDGET: BrowserScreencastFrameBudget = {
  quality: 70,
  maxWidth: 1440,
  maxHeight: 900,
  everyNthFrame: 1,
  minFrameIntervalMs: 50
}

async function setupPageWithBinaryControl(hooks?: Parameters<typeof createFakeScreencastGuest>[0]) {
  const { webContents, commands } = createFakeScreencastGuest(hooks)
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
    ...DESKTOP_BUDGET,
    ...DESKTOP_VIEWPORT,
    holdPaint: () => () => {},
    ...screencastLaneViewers(pendingPage, firstLaneViewers)
  })
  const firstLane = createScreencastLane(
    started.then((session) => session.firstLane),
    firstLaneViewers,
    DESKTOP_BUDGET
  )
  pendingPage.lanes.push(firstLane)
  const page: ActiveBrowserScreencastPage = Object.assign(pendingPage, { started })

  const emitted: BrowserScreencastResult[] = []
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  const subscriber: ActiveBrowserScreencastSubscriber = {
    sendBinary: () => true,
    emit: (event) => emitted.push(event),
    done,
    resolveDone,
    viewport: { ...DESKTOP_VIEWPORT },
    budget: { ...DESKTOP_BUDGET },
    lane: firstLane,
    pendingFrame: null,
    pendingFrameRetry: null,
    delivery: INITIAL_SCREENCAST_SUBSCRIBER_DELIVERY,
    frameCredit: null,
    pointerEvents: false,
    contextMenus: false,
    stopViewerEvents: null,
    stopBinaryControl: null
  }
  let onBinaryMessage: ((bytes: Uint8Array) => void) | null = null
  attachScreencastBinaryControl({
    active: page,
    subscriptionId: 'sub-desktop',
    subscriber,
    registerBinaryMessageHandler: (handler) => {
      onBinaryMessage = handler
      return () => {
        onBinaryMessage = null
      }
    }
  })
  page.subscribers.set('sub-desktop', subscriber)
  firstLane.subscriptionIds.add('sub-desktop')
  page.viewportOwnerSubscriptionId = 'sub-desktop'

  const session = await started
  page.session = session
  page.appliedViewport = { ...DESKTOP_VIEWPORT }
  page.viewportMutationSeq = 0
  // Wait for initial start snapshot so baseline command counts are settled.
  await vi.waitFor(() => {
    expect(commands.some((cmd) => cmd.method === 'Page.captureScreenshot')).toBe(true)
  })

  return {
    page,
    session,
    commands,
    emitted,
    sendUpdateViewport: (viewport: {
      viewportWidth: number
      viewportHeight: number
      deviceScaleFactor?: number
      mobile?: boolean
    }) => {
      onBinaryMessage!(
        encodeBrowserScreencastUpdateViewport({
          viewportWidth: viewport.viewportWidth,
          viewportHeight: viewport.viewportHeight,
          deviceScaleFactor: viewport.deviceScaleFactor ?? 1,
          mobile: viewport.mobile ?? false,
          maxWidth: 3840,
          maxHeight: 2160
        })
      )
    }
  }
}

describe('binary UpdateViewport host invariants (STA-21144, STA-21145)', () => {
  it('skips unchanged no-op UpdateViewport frames without queueing CDP or capture work', async () => {
    const { page, session, commands, emitted, sendUpdateViewport } =
      await setupPageWithBinaryControl()
    const metricsBefore = commands.filter(
      (cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride'
    ).length
    const capturesBefore = commands.filter((cmd) => cmd.method === 'Page.captureScreenshot').length

    for (let i = 0; i < 5; i += 1) {
      sendUpdateViewport({ viewportWidth: 800, viewportHeight: 600 })
    }
    // Each no-op is confirmed on the spot; a queued update would confirm only the latest, later.
    expect(emitted.filter((event) => event.type === 'viewportUpdated').length).toBe(5)
    expect(
      commands.filter((cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride').length
    ).toBe(metricsBefore)
    expect(commands.filter((cmd) => cmd.method === 'Page.captureScreenshot').length).toBe(
      capturesBefore
    )

    leaveScreencastPage(page, 'sub-desktop', session)
    await session.done
  })

  it('coalesces bursts of distinct UpdateViewport frames to latest-wins (1 in-flight + at most 1 queued)', async () => {
    let holdFirstResizeCapture = false
    const captureGate = createDeferred<unknown>()
    let gatedCaptureSeen = false

    const { page, session, commands, emitted, sendUpdateViewport } =
      await setupPageWithBinaryControl({
        onSendCommand: (method) => {
          if (method === 'Page.captureScreenshot' && holdFirstResizeCapture && !gatedCaptureSeen) {
            gatedCaptureSeen = true
            return captureGate.promise
          }
          return undefined
        }
      })

    // Add a second lane so each reemulate would trigger multi-lane capture work if uncoalesced.
    const secondLane = joinScreencastLane(page, SECOND_LANE_BUDGET, (viewers) =>
      screencastLaneViewers(page, viewers)
    )
    const secondSubDone = createDeferred<void>()
    page.subscribers.set('sub-co-viewer', {
      sendBinary: () => true,
      done: secondSubDone.promise,
      resolveDone: () => secondSubDone.resolve(),
      viewport: {
        viewportWidth: undefined,
        viewportHeight: undefined,
        deviceScaleFactor: undefined,
        mobile: false
      },
      budget: SECOND_LANE_BUDGET,
      lane: secondLane,
      pendingFrame: null,
      pendingFrameRetry: null,
      delivery: INITIAL_SCREENCAST_SUBSCRIBER_DELIVERY,
      frameCredit: null,
      pointerEvents: false,
      contextMenus: false,
      stopViewerEvents: null,
      stopBinaryControl: null
    })
    secondLane.subscriptionIds.add('sub-co-viewer')
    await secondLane.opened
    await vi.waitFor(() => {
      expect(commands.filter((cmd) => cmd.method === 'Page.captureScreenshot').length).toBe(2)
    })

    const metricsBefore = commands.filter(
      (cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride'
    ).length
    const capturesBefore = commands.filter((cmd) => cmd.method === 'Page.captureScreenshot').length
    holdFirstResizeCapture = true

    // First resize enters in-flight capture and blocks on captureGate.
    sendUpdateViewport({ viewportWidth: 900, viewportHeight: 600 })
    await vi.waitFor(() => {
      expect(gatedCaptureSeen).toBe(true)
    })

    // Burst 10 distinct resizes while capture #1 is stalled; all must coalesce into 1 trailing pass.
    for (let i = 1; i <= 10; i += 1) {
      sendUpdateViewport({ viewportWidth: 1000 + i * 20, viewportHeight: 700 })
    }

    captureGate.resolve({ data: TINY_JPEG_BASE64 })

    await vi.waitFor(() => {
      const updated = emitted.findLast((event) => event.type === 'viewportUpdated')
      expect(updated).toMatchObject({
        type: 'viewportUpdated',
        viewportWidth: 1200,
        viewportHeight: 700
      })
    })
    // The superseded 900x600 pass captures 1 lane, the trailing 1200x700 pass both (NOT 2 * 11 = 22).
    await vi.waitFor(() => {
      expect(
        commands.filter((cmd) => cmd.method === 'Page.captureScreenshot').length - capturesBefore
      ).toBe(3)
    })

    // 1 in-flight (900x600) + 1 coalesced trailing (1200x700) = 2 metrics overrides, never 11.
    const metricsAdded =
      commands.filter((cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride').length -
      metricsBefore
    expect(metricsAdded).toBe(2)
    const lastMetrics = commands.findLast(
      (cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride'
    )
    expect(lastMetrics?.params).toMatchObject({ width: 1200, height: 700 })

    leaveScreencastPage(page, 'sub-co-viewer', session)
    leaveScreencastPage(page, 'sub-desktop', session)
    await session.done
  })

  it('propagates Emulation.setDeviceMetricsOverride failures as subscriber stream errors instead of dropping them silently', async () => {
    let failMetrics = false
    const { page, session, emitted, sendUpdateViewport } = await setupPageWithBinaryControl({
      onSendCommand: (method) => {
        if (method === 'Emulation.setDeviceMetricsOverride' && failMetrics) {
          return Promise.reject(new Error('CDP metrics override failed'))
        }
        return undefined
      }
    })

    failMetrics = true
    sendUpdateViewport({ viewportWidth: 1440, viewportHeight: 900 })
    // A repeat while the first is still in flight must not be confirmed early.
    sendUpdateViewport({ viewportWidth: 1440, viewportHeight: 900 })

    await vi.waitFor(() => {
      expect(emitted).toContainEqual({
        type: 'error',
        message: 'CDP metrics override failed'
      })
    })
    expect(emitted.some((event) => event.type === 'viewportUpdated')).toBe(false)

    // Retry with the same dimensions after a failure must not be suppressed as a no-op.
    failMetrics = false
    sendUpdateViewport({ viewportWidth: 1440, viewportHeight: 900 })
    await vi.waitFor(() => {
      expect(emitted).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 1440,
        viewportHeight: 900,
        deviceScaleFactor: 1,
        mobile: false
      })
    })

    leaveScreencastPage(page, 'sub-desktop', session)
    await session.done
  })

  it('does not treat a fallback owner viewport as applied when ownership handoff failed', async () => {
    let failMetrics = false
    const { page, session, commands } = await setupPageWithBinaryControl({
      onSendCommand: (method) => {
        if (method === 'Emulation.setDeviceMetricsOverride' && failMetrics) {
          return Promise.reject(new Error('handoff metrics failed'))
        }
        return undefined
      }
    })

    const fallbackEmitted: BrowserScreencastResult[] = []
    const fallbackDone = createDeferred<void>()
    const fallbackViewport: BrowserScreencastViewport = {
      viewportWidth: 430,
      viewportHeight: 932,
      deviceScaleFactor: 2,
      mobile: true
    }
    const fallbackSub: ActiveBrowserScreencastSubscriber = {
      sendBinary: () => true,
      emit: (event) => fallbackEmitted.push(event),
      done: fallbackDone.promise,
      resolveDone: () => fallbackDone.resolve(),
      viewport: { ...fallbackViewport },
      budget: { ...DESKTOP_BUDGET },
      lane: page.lanes[0]!,
      pendingFrame: null,
      pendingFrameRetry: null,
      delivery: INITIAL_SCREENCAST_SUBSCRIBER_DELIVERY,
      frameCredit: null,
      pointerEvents: false,
      contextMenus: false,
      stopViewerEvents: null,
      stopBinaryControl: null
    }
    let onFallbackBinary: ((bytes: Uint8Array) => void) | null = null
    attachScreencastBinaryControl({
      active: page,
      subscriptionId: 'sub-fallback',
      subscriber: fallbackSub,
      registerBinaryMessageHandler: (handler) => {
        onFallbackBinary = handler
        return () => {
          onFallbackBinary = null
        }
      }
    })
    page.subscribers.set('sub-fallback', fallbackSub)
    page.lanes[0]!.subscriptionIds.add('sub-fallback')

    // Previous owner leaves while metrics override rejects: handoff owns B, but B's viewport was NOT applied.
    failMetrics = true
    const metricsBeforeLeave = commands.filter(
      (cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride'
    ).length
    leaveScreencastPage(page, 'sub-desktop', session)
    expect(page.viewportOwnerSubscriptionId).toBe('sub-fallback')
    await vi.waitFor(() => {
      expect(
        commands.filter((cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride').length
      ).toBe(metricsBeforeLeave + 1)
    })

    // Sending B's same viewport must apply it rather than taking the no-op shortcut.
    failMetrics = false
    const metricsBeforeRetry = commands.filter(
      (cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride'
    ).length
    onFallbackBinary!(
      encodeBrowserScreencastUpdateViewport({
        viewportWidth: 430,
        viewportHeight: 932,
        deviceScaleFactor: 2,
        mobile: true
      })
    )
    await vi.waitFor(() => {
      expect(fallbackEmitted).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 430,
        viewportHeight: 932,
        deviceScaleFactor: 2,
        mobile: true
      })
    })
    expect(
      commands.filter((cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride').length
    ).toBe(metricsBeforeRetry + 1)

    // Once actually applied, a repeat from B is a true no-op.
    const metricsAfterApply = commands.filter(
      (cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride'
    ).length
    onFallbackBinary!(
      encodeBrowserScreencastUpdateViewport({
        viewportWidth: 430,
        viewportHeight: 932,
        deviceScaleFactor: 2,
        mobile: true
      })
    )
    expect(fallbackEmitted.filter((event) => event.type === 'viewportUpdated')).toHaveLength(2)
    expect(
      commands.filter((cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride').length
    ).toBe(metricsAfterApply)

    leaveScreencastPage(page, 'sub-fallback', session)
    await session.done
  })

  it('does not confirm a coalesced subscriber viewport that was superseded by another subscriber', async () => {
    let holdFirstResizeCapture = false
    const captureGate = createDeferred<unknown>()
    let gatedCaptureSeen = false

    const {
      page,
      session,
      emitted: emittedA,
      sendUpdateViewport: sendA
    } = await setupPageWithBinaryControl({
      onSendCommand: (method) => {
        if (method === 'Page.captureScreenshot' && holdFirstResizeCapture && !gatedCaptureSeen) {
          gatedCaptureSeen = true
          return captureGate.promise
        }
        return undefined
      }
    })

    const emittedB: BrowserScreencastResult[] = []
    const doneB = createDeferred<void>()
    const subB: ActiveBrowserScreencastSubscriber = {
      sendBinary: () => true,
      emit: (event) => emittedB.push(event),
      done: doneB.promise,
      resolveDone: () => doneB.resolve(),
      viewport: { ...DESKTOP_VIEWPORT },
      budget: { ...DESKTOP_BUDGET },
      lane: page.lanes[0]!,
      pendingFrame: null,
      pendingFrameRetry: null,
      delivery: INITIAL_SCREENCAST_SUBSCRIBER_DELIVERY,
      frameCredit: null,
      pointerEvents: false,
      contextMenus: false,
      stopViewerEvents: null,
      stopBinaryControl: null
    }
    let onBinaryB: ((bytes: Uint8Array) => void) | null = null
    attachScreencastBinaryControl({
      active: page,
      subscriptionId: 'sub-b',
      subscriber: subB,
      registerBinaryMessageHandler: (handler) => {
        onBinaryB = handler
        return () => {
          onBinaryB = null
        }
      }
    })
    page.subscribers.set('sub-b', subB)
    page.lanes[0]!.subscriptionIds.add('sub-b')

    // Start an in-flight resize so the next two cross-subscriber requests coalesce into one queued pass.
    holdFirstResizeCapture = true
    sendA({ viewportWidth: 900, viewportHeight: 600 })
    await vi.waitFor(() => {
      expect(gatedCaptureSeen).toBe(true)
    })

    // B queues 1000x700, then A supersedes it with 1100x700 before the queued pass runs.
    onBinaryB!(
      encodeBrowserScreencastUpdateViewport({
        viewportWidth: 1000,
        viewportHeight: 700,
        deviceScaleFactor: 1,
        mobile: false
      })
    )
    sendA({ viewportWidth: 1100, viewportHeight: 700 })

    captureGate.resolve({ data: TINY_JPEG_BASE64 })

    await vi.waitFor(() => {
      expect(emittedA).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 1100,
        viewportHeight: 700,
        deviceScaleFactor: 1,
        mobile: false
      })
    })
    // B's superseded 1000x700 never landed and must never be falsely confirmed.
    expect(emittedB.filter((event) => event.type === 'viewportUpdated')).toEqual([])

    leaveScreencastPage(page, 'sub-b', session)
    leaveScreencastPage(page, 'sub-desktop', session)
    await session.done
  })
})
