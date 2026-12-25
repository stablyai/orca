import { describe, expect, it, vi } from 'vitest'
import { INITIAL_SCREENCAST_SUBSCRIBER_DELIVERY } from './browser-screencast-ghost-subscriber-eviction'
import {
  joinScreencastLane,
  leaveScreencastPage,
  screencastLaneViewers
} from './browser-screencast-page-lanes'
import {
  createDeferred,
  SECOND_LANE_BUDGET,
  setupPageWithBinaryControl,
  TINY_JPEG_BASE64
} from './browser-screencast-binary-control-test-harness'

describe('binary UpdateViewport host invariants (STA-21144, STA-21145)', () => {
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
})
