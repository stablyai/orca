import { Buffer } from 'node:buffer'
import { describe, expect, it, vi } from 'vitest'
import {
  decodeBrowserScreencastFrame,
  encodeBrowserScreencastUpdateViewport
} from '../../../../shared/browser/screencast/browser-screencast-protocol'
import type { BrowserScreencastResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import {
  bumpGuestDeviceMetricsEpoch,
  readGuestDeviceMetricsEpoch
} from '../../../browser/cdp/debugger/guest-cdp-command'
import type { BrowserScreencastViewport } from '../../../browser/cdp/screencast/browser-screencast-stream-types'
import { attachScreencastBinaryControl } from './browser-screencast-binary-control'
import type { ActiveBrowserScreencastSubscriber } from './browser-screencast-contracts'
import { INITIAL_SCREENCAST_SUBSCRIBER_DELIVERY } from './browser-screencast-ghost-subscriber-eviction'
import {
  joinScreencastLane,
  leaveScreencastPage,
  screencastLaneViewers
} from './browser-screencast-page-lanes'
import {
  createDeferred,
  createJpegBase64,
  DESKTOP_BUDGET,
  DESKTOP_VIEWPORT,
  SECOND_LANE_BUDGET,
  setupPageWithBinaryControl,
  TINY_JPEG_BASE64,
  type Deferred
} from './browser-screencast-binary-control-test-harness'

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

  it('propagates Emulation.setDeviceMetricsOverride failures as non-fatal viewportUpdateFailed events with latest requestId', async () => {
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
    sendUpdateViewport({ viewportWidth: 1440, viewportHeight: 900, requestId: 1 })
    // A repeat while the first is still in flight must not be confirmed early, and carries requestId 2.
    sendUpdateViewport({ viewportWidth: 1440, viewportHeight: 900, requestId: 2 })

    await vi.waitFor(() => {
      expect(emitted).toContainEqual({
        type: 'viewportUpdateFailed',
        message: 'CDP metrics override failed',
        requestId: 2
      })
    })
    expect(emitted.some((event) => event.type === 'error')).toBe(false)
    expect(emitted.some((event) => event.type === 'viewportUpdated')).toBe(false)

    // Retry with the same dimensions after a failure must not be suppressed as a no-op.
    failMetrics = false
    sendUpdateViewport({ viewportWidth: 1440, viewportHeight: 900, requestId: 3 })
    await vi.waitFor(() => {
      expect(emitted).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 1440,
        viewportHeight: 900,
        deviceScaleFactor: 1,
        mobile: false,
        requestId: 3
      })
    })

    leaveScreencastPage(page, 'sub-desktop', session)
    await session.done
  })

  it('re-applies metrics and advances guestDeviceMetricsEpoch when another writer invalidated the duplicate fast-path', async () => {
    const { webContents, page, session, commands, emitted, sendUpdateViewport } =
      await setupPageWithBinaryControl()
    const metricsBefore = commands.filter(
      (cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride'
    ).length

    // External shared-guest writer (e.g. browser.setViewport) mutates device metrics and bumps the epoch.
    const externalEpoch = bumpGuestDeviceMetricsEpoch(webContents)

    sendUpdateViewport({ viewportWidth: 800, viewportHeight: 600, requestId: 11 })
    await vi.waitFor(() => {
      expect(emitted).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 800,
        viewportHeight: 600,
        deviceScaleFactor: 1,
        mobile: false,
        requestId: 11
      })
    })
    expect(
      commands.filter((cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride').length
    ).toBe(metricsBefore + 1)
    expect(readGuestDeviceMetricsEpoch(webContents)).toBeGreaterThan(externalEpoch)

    // Once re-asserted at the current epoch, a subsequent duplicate takes the fast-path and still echoes requestId.
    const metricsAfterReassert = commands.filter(
      (cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride'
    ).length
    sendUpdateViewport({ viewportWidth: 800, viewportHeight: 600, requestId: 12 })
    expect(emitted).toContainEqual({
      type: 'viewportUpdated',
      viewportWidth: 800,
      viewportHeight: 600,
      deviceScaleFactor: 1,
      mobile: false,
      requestId: 12
    })
    expect(
      commands.filter((cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride').length
    ).toBe(metricsAfterReassert)

    leaveScreencastPage(page, 'sub-desktop', session)
    await session.done
  })

  it('confirms viewportUpdated immediately when start, queued clean-frame, or resize captures are hung and preserves cleanMark', async () => {
    let captureCount = 0
    const hungStartCapture = createDeferred<unknown>()
    const hungResizeCapture = createDeferred<unknown>()
    const goodCapture = () =>
      Promise.resolve({
        getSize: () => ({ width: 1440, height: 900 }),
        resize: () => ({ toJPEG: () => Buffer.from(TINY_JPEG_BASE64, 'base64') }),
        toJPEG: () => Buffer.from(TINY_JPEG_BASE64, 'base64')
      })
    const { page, session, commands, emitted, sentFrames, sendUpdateViewport } =
      await setupPageWithBinaryControl({
        onCapturePage: () => {
          captureCount += 1
          if (captureCount === 1) {
            return hungStartCapture.promise
          }
          if (captureCount === 2) {
            return hungResizeCapture.promise
          }
          return goodCapture()
        }
      })

    // Start snapshot (#1) is hung in capturePage; queue a clean-frame behind it, then resize.
    // Both #1 and the queued clean-frame must abort immediately without running capturePage for the clean-frame.
    await vi.waitFor(() => {
      expect(captureCount).toBe(1)
    })
    session.emitCleanFrame(42)
    sendUpdateViewport({ viewportWidth: 1200, viewportHeight: 800, requestId: 21 })
    await vi.waitFor(() => {
      expect(emitted).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 1200,
        viewportHeight: 800,
        deviceScaleFactor: 1,
        mobile: false,
        requestId: 21
      })
    })
    // Capture #2 is resize #1's own snapshot (the queued clean-frame skipped capturePage and deferred cleanMark 42).
    await vi.waitFor(() => {
      expect(captureCount).toBe(2)
    })

    // Resize #2 while resize #1's capturePage (#2) is hung must abort it and carry deferred cleanMark 42 onto #3.
    sendUpdateViewport({ viewportWidth: 1440, viewportHeight: 900, requestId: 22 })
    await vi.waitFor(() => {
      expect(emitted).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 1440,
        viewportHeight: 900,
        deviceScaleFactor: 1,
        mobile: false,
        requestId: 22
      })
    })
    await vi.waitFor(() => {
      const marked = sentFrames
        .map((bytes) => decodeBrowserScreencastFrame(bytes))
        .find((frame) => frame?.metadata.cleanMark === 42)
      expect(marked?.metadata).toMatchObject({
        deviceWidth: 1440,
        deviceHeight: 900,
        cleanMark: 42
      })
    })
    expect(captureCount).toBe(3)
    expect(commands.filter((cmd) => cmd.method === 'Page.captureScreenshot')).toHaveLength(0)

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

  it('waits past the 1s gate for slow offscreen capturePage on resize and stop, while skipping queued captures and confirming once metrics land (STA-21516)', async () => {
    vi.useFakeTimers()
    try {
      let captureCount = 0
      let activeCaptures = 0
      let activePaintHolds = 0
      let overlappingViewportChangeWithActiveCapture = false
      const slowStartCapture = createDeferred<unknown>()
      const slowPostResizeCapture = createDeferred<unknown>()
      const makeNativeImage = (width: number, height: number) => ({
        getSize: () => ({ width, height }),
        resize: () => ({ toJPEG: () => Buffer.from(createJpegBase64(width, height), 'base64') }),
        toJPEG: () => Buffer.from(createJpegBase64(width, height), 'base64')
      })

      const { page, session, commands, emitted, sendUpdateViewport } =
        await setupPageWithBinaryControl({
          isOffscreen: true,
          onHoldPaint: () => {
            activePaintHolds += 1
            return () => {
              activePaintHolds -= 1
            }
          },
          onSendCommand: (method) => {
            if (
              (method === 'Emulation.setDeviceMetricsOverride' ||
                method === 'Emulation.clearDeviceMetricsOverride') &&
              activeCaptures > 0
            ) {
              overlappingViewportChangeWithActiveCapture = true
            }
            return undefined
          },
          onCapturePage: () => {
            captureCount += 1
            activeCaptures += 1
            const pending =
              captureCount === 1 ? slowStartCapture.promise : slowPostResizeCapture.promise
            return pending.finally(() => {
              activeCaptures -= 1
            })
          }
        })

      // Flush microtasks so the initial start snapshot enters capturePage.
      await vi.advanceTimersByTimeAsync(0)
      expect(captureCount).toBe(1)
      expect(activeCaptures).toBe(1)
      expect(activePaintHolds).toBe(1)
      const metricsBeforeResize = commands.filter(
        (cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride'
      ).length

      // Queue a clean-frame behind capture #1, then supersede both with a resize.
      session.emitCleanFrame(99)
      sendUpdateViewport({ viewportWidth: 1200, viewportHeight: 800, requestId: 31 })

      // Advance past offscreen-page-viewport-capture-gate's 1s CAPTURE_SETTLE_LIMIT_MS while capture #1 is still drawing.
      await vi.advanceTimersByTimeAsync(1_500)
      expect(overlappingViewportChangeWithActiveCapture).toBe(false)
      expect(
        commands.filter((cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride').length
      ).toBe(metricsBeforeResize)
      expect(activeCaptures).toBe(1)
      expect(activePaintHolds).toBe(1)

      // Once capture #1 settles at 1.5s, the queued clean-frame skips capturePage, metrics apply with zero active captures,
      // and viewportUpdated confirms immediately without waiting on capture #2.
      slowStartCapture.resolve(makeNativeImage(800, 600))
      await vi.advanceTimersByTimeAsync(0)
      expect(overlappingViewportChangeWithActiveCapture).toBe(false)
      expect(emitted).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 1200,
        viewportHeight: 800,
        deviceScaleFactor: 1,
        mobile: false,
        requestId: 31
      })
      // Post-resize capture #2 is now in flight; queued clean-frame never ran capturePage.
      expect(captureCount).toBe(2)
      expect(activeCaptures).toBe(1)

      // Stopping while capture #2 is slow-drawing must also wait past the 1s gate before clearing metrics.
      leaveScreencastPage(page, 'sub-desktop', session)
      await vi.advanceTimersByTimeAsync(1_500)
      expect(overlappingViewportChangeWithActiveCapture).toBe(false)
      expect(
        commands.filter((cmd) => cmd.method === 'Emulation.clearDeviceMetricsOverride')
      ).toHaveLength(0)

      slowPostResizeCapture.resolve(makeNativeImage(1200, 800))
      await vi.advanceTimersByTimeAsync(0)
      await session.done
      expect(overlappingViewportChangeWithActiveCapture).toBe(false)
      expect(activeCaptures).toBe(0)
      expect(activePaintHolds).toBe(0)
      expect(
        commands.filter((cmd) => cmd.method === 'Emulation.clearDeviceMetricsOverride')
      ).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('bounds a genuinely hung offscreen capturePage on resize well under the 10s client confirm timeout (STA-21516)', async () => {
    vi.useFakeTimers()
    try {
      const hungCapture = createDeferred<unknown>()
      const { page, session, emitted, sendUpdateViewport } = await setupPageWithBinaryControl({
        isOffscreen: true,
        onCapturePage: () => hungCapture.promise
      })

      await vi.advanceTimersByTimeAsync(0)
      sendUpdateViewport({ viewportWidth: 1200, viewportHeight: 800, requestId: 32 })

      // Still waiting inside the 4s grace window at 3s.
      await vi.advanceTimersByTimeAsync(3_000)
      expect(emitted.some((event) => event.type === 'viewportUpdated')).toBe(false)

      // 4s grace + 1s offscreen gate = 5s total, leaving ~5s headroom before the client's 10s confirm timeout.
      await vi.advanceTimersByTimeAsync(2_500)
      expect(emitted).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 1200,
        viewportHeight: 800,
        deviceScaleFactor: 1,
        mobile: false,
        requestId: 32
      })

      hungCapture.resolve(null)
      leaveScreencastPage(page, 'sub-desktop', session)
      await vi.advanceTimersByTimeAsync(5_500)
      await session.done
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not relabel prior-layout live frames or silently re-apply rejected dimensions when metrics fail (STA-21527)', async () => {
    let pendingResizeMetrics: Deferred<unknown> | null = null
    let holdNextMetrics = false
    const {
      page,
      session,
      commands,
      emitted,
      sentFrames,
      emitDebuggerMessage,
      sendUpdateViewport
    } = await setupPageWithBinaryControl({
      isOffscreen: true,
      onSendCommand: (method) => {
        if (method === 'Emulation.setDeviceMetricsOverride' && holdNextMetrics) {
          holdNextMetrics = false
          pendingResizeMetrics = createDeferred<unknown>()
          return pendingResizeMetrics.promise
        }
        return undefined
      }
    })

    // Small resize (800x600 -> 810x606): outside tracker's 3px near-match, inside live-frame's 2% tolerance.
    holdNextMetrics = true
    sendUpdateViewport({ viewportWidth: 810, viewportHeight: 606, requestId: 41 })
    await vi.waitFor(() => {
      expect(pendingResizeMetrics).not.toBeNull()
    })

    // Prior-layout 800x600 live frame arrives before metrics fail; it must stay labeled 800x600, never 810x606.
    const framesBeforeLive = sentFrames.length
    emitDebuggerMessage('Page.screencastFrame', {
      data: createJpegBase64(800, 600),
      sessionId: 101,
      metadata: { deviceWidth: 800, deviceHeight: 600, pageScaleFactor: 1, offsetTop: 0 }
    })
    await vi.waitFor(() => {
      expect(sentFrames.length).toBeGreaterThan(framesBeforeLive)
    })
    expect(decodeBrowserScreencastFrame(sentFrames.at(-1)!)?.metadata).toMatchObject({
      deviceWidth: 800,
      deviceHeight: 600
    })

    // Metrics fail -> viewportUpdateFailed emitted; a subsequent prior-layout frame and snapshot stay at 800x600.
    pendingResizeMetrics!.reject(new Error('transient CDP metrics error'))
    await vi.waitFor(() => {
      expect(emitted).toContainEqual({
        type: 'viewportUpdateFailed',
        message: 'transient CDP metrics error',
        requestId: 41
      })
    })
    const framesBeforePostFail = sentFrames.length
    emitDebuggerMessage('Page.screencastFrame', {
      data: createJpegBase64(800, 600),
      sessionId: 102,
      metadata: { deviceWidth: 800, deviceHeight: 600, pageScaleFactor: 1, offsetTop: 1 }
    })
    await vi.waitFor(() => {
      expect(sentFrames.length).toBeGreaterThan(framesBeforePostFail)
    })
    expect(decodeBrowserScreencastFrame(sentFrames.at(-1)!)?.metadata).toMatchObject({
      deviceWidth: 800,
      deviceHeight: 600
    })

    // A later snapshot after the failed resize must not silently apply the rejected 810x606 viewport.
    session.emitCleanFrame(77)
    await vi.waitFor(() => {
      expect(
        sentFrames
          .map((bytes) => decodeBrowserScreencastFrame(bytes))
          .some((frame) => frame?.metadata.cleanMark === 77)
      ).toBe(true)
    })
    const cleanFrame = sentFrames
      .map((bytes) => decodeBrowserScreencastFrame(bytes))
      .find((frame) => frame?.metadata.cleanMark === 77)
    expect(cleanFrame?.metadata).toMatchObject({
      deviceWidth: 800,
      deviceHeight: 600,
      cleanMark: 77
    })
    expect(
      commands.findLast((cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride')?.params
    ).toMatchObject({ width: 800, height: 600 })

    // Once an explicit retry succeeds, lanes advance and live 810x606 frames report 810x606.
    sendUpdateViewport({ viewportWidth: 810, viewportHeight: 606, requestId: 42 })
    await vi.waitFor(() => {
      expect(emitted).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 810,
        viewportHeight: 606,
        deviceScaleFactor: 1,
        mobile: false,
        requestId: 42
      })
    })
    const framesBeforeAppliedLive = sentFrames.length
    emitDebuggerMessage('Page.screencastFrame', {
      data: createJpegBase64(810, 606),
      sessionId: 103,
      metadata: { deviceWidth: 810, deviceHeight: 606, pageScaleFactor: 1, offsetTop: 0 }
    })
    await vi.waitFor(() => {
      expect(sentFrames.length).toBeGreaterThan(framesBeforeAppliedLive)
    })
    expect(decodeBrowserScreencastFrame(sentFrames.at(-1)!)?.metadata).toMatchObject({
      deviceWidth: 810,
      deviceHeight: 606
    })

    leaveScreencastPage(page, 'sub-desktop', session)
    await session.done
  })
})
