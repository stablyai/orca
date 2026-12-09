import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { decodeBrowserScreencastFrame } from '../../../../shared/browser/screencast/browser-screencast-protocol'
import { bumpGuestDeviceMetricsEpoch } from '../../../browser/cdp/debugger/guest-cdp-command'
import { startBrowserScreencast } from '../../../browser/cdp/screencast/browser-screencast-stream'
import { leaveScreencastPage } from './browser-screencast-page-lanes'
import {
  createDeferred,
  createJpegBase64,
  DESKTOP_BUDGET,
  DESKTOP_VIEWPORT,
  SECOND_LANE_BUDGET,
  setupPageWithBinaryControl
} from './browser-screencast-binary-control-test-harness'

describe('offscreen screencast capture and metrics commit invariants (STA-21638, STA-21639)', () => {
  it('never commits lanes or confirms viewportUpdated on persistent concurrent epoch mismatch, and recovers on a transient mismatch (STA-21639)', async () => {
    let remainingEpochBumps = 0
    let emitIncompatibleFrameOnNextMetrics = false
    let targetGuest: Parameters<typeof bumpGuestDeviceMetricsEpoch>[0] | null = null
    let emitMidApplyFrame: (() => void) | null = null
    const {
      webContents,
      page,
      session,
      emitted,
      sentFrames,
      emitDebuggerMessage,
      sendUpdateViewport
    } = await setupPageWithBinaryControl({
      isOffscreen: true,
      onSendCommand: (method) => {
        if (method === 'Emulation.setDeviceMetricsOverride') {
          if (remainingEpochBumps > 0 && targetGuest) {
            remainingEpochBumps -= 1
            bumpGuestDeviceMetricsEpoch(targetGuest)
          }
          if (emitIncompatibleFrameOnNextMetrics) {
            emitIncompatibleFrameOnNextMetrics = false
            emitMidApplyFrame?.()
          }
        }
        return undefined
      }
    })
    targetGuest = webContents
    emitMidApplyFrame = () => {
      emitDebuggerMessage('Page.screencastFrame', {
        data: createJpegBase64(1200, 800),
        sessionId: 204,
        metadata: { deviceWidth: 1200, deviceHeight: 800, pageScaleFactor: 1, offsetTop: 0 }
      })
    }

    // Persistent concurrent writer bumps epoch across all bounded retry attempts for 810x606.
    remainingEpochBumps = 10
    sendUpdateViewport({ viewportWidth: 810, viewportHeight: 606, requestId: 51 })
    await vi.waitFor(() => {
      expect(emitted).toContainEqual(
        expect.objectContaining({ type: 'viewportUpdateFailed', requestId: 51 })
      )
    })
    expect(emitted.some((event) => event.type === 'viewportUpdated')).toBe(false)
    expect(page.appliedViewport).toBeNull()

    // Existing lane must stay at 800x600 rather than relabeling an 800x600 live frame as 810x606.
    const framesBeforeExisting = sentFrames.length
    emitDebuggerMessage('Page.screencastFrame', {
      data: createJpegBase64(800, 600),
      sessionId: 201,
      metadata: { deviceWidth: 800, deviceHeight: 600, pageScaleFactor: 1, offsetTop: 0 }
    })
    await vi.waitFor(() => {
      expect(sentFrames.length).toBeGreaterThan(framesBeforeExisting)
    })
    expect(decodeBrowserScreencastFrame(sentFrames.at(-1)!)?.metadata).toMatchObject({
      deviceWidth: 800,
      deviceHeight: 600
    })

    // Newly opened lane must also seed from the confirmed 800x600 viewport, not unconfirmed 810x606.
    const secondLaneFrames: Uint8Array<ArrayBufferLike>[] = []
    const secondLane = await session.openLane(SECOND_LANE_BUDGET, {
      onFrame: (bytes) => {
        secondLaneFrames.push(bytes)
        return true
      }
    })
    const framesBeforeSecond = secondLaneFrames.length
    emitDebuggerMessage(
      'Page.screencastFrame',
      {
        data: createJpegBase64(800, 600),
        sessionId: 202,
        metadata: { deviceWidth: 800, deviceHeight: 600, pageScaleFactor: 1, offsetTop: 1 }
      },
      'lane-session-1'
    )
    await vi.waitFor(() => {
      expect(secondLaneFrames.length).toBeGreaterThan(framesBeforeSecond)
    })
    expect(decodeBrowserScreencastFrame(secondLaneFrames.at(-1)!)?.metadata).toMatchObject({
      deviceWidth: 800,
      deviceHeight: 600
    })

    // Later snapshot after exhausted retries must not silently apply the rolled-back 810x606 target.
    remainingEpochBumps = 0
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

    // A single transient epoch bump recovers via bounded retry and updates both lanes to 810x606.
    remainingEpochBumps = 1
    sendUpdateViewport({ viewportWidth: 810, viewportHeight: 606, requestId: 52 })
    await vi.waitFor(() => {
      expect(emitted).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 810,
        viewportHeight: 606,
        deviceScaleFactor: 1,
        mobile: false,
        requestId: 52
      })
    })
    const framesBeforeConfirmed = secondLaneFrames.length
    emitDebuggerMessage(
      'Page.screencastFrame',
      {
        data: createJpegBase64(810, 606),
        sessionId: 203,
        metadata: { deviceWidth: 810, deviceHeight: 606, pageScaleFactor: 1, offsetTop: 0 }
      },
      'lane-session-1'
    )
    await vi.waitFor(() => {
      expect(secondLaneFrames.length).toBeGreaterThan(framesBeforeConfirmed)
    })
    expect(decodeBrowserScreencastFrame(secondLaneFrames.at(-1)!)?.metadata).toMatchObject({
      deviceWidth: 810,
      deviceHeight: 606
    })

    // A live frame arriving at the new size mid-apply invalidates the local metrics cache but must still confirm.
    remainingEpochBumps = 0
    emitIncompatibleFrameOnNextMetrics = true
    sendUpdateViewport({ viewportWidth: 1200, viewportHeight: 800, requestId: 53 })
    await vi.waitFor(() => {
      expect(emitted).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 1200,
        viewportHeight: 800,
        deviceScaleFactor: 1,
        mobile: false,
        requestId: 53
      })
    })

    secondLane.stop()
    leaveScreencastPage(page, 'sub-desktop', session)
    await session.done
  })

  it('guards offscreen viewport changes and stop clears behind one page-wide capture deadline and releases hung lane occupancy for fallback snapshots (STA-21638)', async () => {
    vi.useFakeTimers()
    try {
      let activeCaptures = 0
      let maxConcurrentCaptures = 0
      let overlappingViewportCommand = false
      const slowCapture = createDeferred<unknown>()
      const makeNativeImage = (width: number, height: number) => ({
        getSize: () => ({ width, height }),
        resize: () => ({ toJPEG: () => Buffer.from(createJpegBase64(width, height), 'base64') }),
        toJPEG: () => Buffer.from(createJpegBase64(width, height), 'base64')
      })

      const first = await setupPageWithBinaryControl({
        isOffscreen: true,
        onSendCommand: (method) => {
          if (
            (method === 'Emulation.setDeviceMetricsOverride' ||
              method === 'Emulation.clearDeviceMetricsOverride') &&
            activeCaptures > 0
          ) {
            overlappingViewportCommand = true
          }
          return undefined
        },
        onCapturePage: () => {
          activeCaptures += 1
          maxConcurrentCaptures = Math.max(maxConcurrentCaptures, activeCaptures)
          return slowCapture.promise.finally(() => {
            activeCaptures -= 1
          })
        }
      })

      await vi.advanceTimersByTimeAsync(0)
      expect(activeCaptures).toBe(1)

      // Queue a clean-frame and resize, then stop while capture #1 is still within the page-wide settle deadline.
      first.session.emitCleanFrame(41)
      first.sendUpdateViewport({ viewportWidth: 1200, viewportHeight: 800, requestId: 61 })
      await vi.advanceTimersByTimeAsync(1_500)
      expect(overlappingViewportCommand).toBe(false)

      leaveScreencastPage(first.page, 'sub-desktop', first.session)
      await vi.advanceTimersByTimeAsync(1_500)
      expect(overlappingViewportCommand).toBe(false)
      expect(maxConcurrentCaptures).toBe(1)

      // Advancing past the shared 4s + 1s settle deadline lets stop complete without starting a second 4s/5s budget.
      await vi.advanceTimersByTimeAsync(2_500)
      await first.session.done
      expect(maxConcurrentCaptures).toBe(1)
      slowCapture.resolve(makeNativeImage(800, 600))
      await vi.advanceTimersByTimeAsync(0)
      expect(activeCaptures).toBe(0)

      // A truly hung capturePage must release lane occupancy at SNAPSHOT_CAPTURE_TIMEOUT_MS so CDP fallback and later captures still land.
      const hungCapture = createDeferred<unknown>()
      const secondCapture = createDeferred<unknown>()
      let secondSessionCaptures = 0
      const second = await setupPageWithBinaryControl({
        isOffscreen: true,
        onCapturePage: () => {
          secondSessionCaptures += 1
          return secondSessionCaptures === 1 ? hungCapture.promise : secondCapture.promise
        }
      })

      await vi.advanceTimersByTimeAsync(0)
      second.session.emitCleanFrame(88)
      await vi.advanceTimersByTimeAsync(10_500)

      // Capture #1 fell back to Page.captureScreenshot before capture #2 settled, then capture #2 began cleanly.
      expect(second.commands.some((cmd) => cmd.method === 'Page.captureScreenshot')).toBe(true)
      expect(second.sentFrames.length).toBeGreaterThanOrEqual(1)
      expect(secondSessionCaptures).toBe(2)

      secondCapture.resolve(makeNativeImage(800, 600))
      await vi.advanceTimersByTimeAsync(0)
      const deliveredClean = second.sentFrames
        .map((bytes) => decodeBrowserScreencastFrame(bytes))
        .find((frame) => frame?.metadata.cleanMark === 88)
      expect(deliveredClean?.metadata).toMatchObject({
        deviceWidth: 800,
        deviceHeight: 600,
        cleanMark: 88
      })

      hungCapture.resolve(null)
      leaveScreencastPage(second.page, 'sub-desktop', second.session)
      await vi.advanceTimersByTimeAsync(5_500)
      await second.session.done
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails startup and clears metrics when persistent concurrent epoch mismatch prevents confirming initial viewport (STA-21639)', async () => {
    const commands: string[] = []
    let attached = false
    const emitter = new EventEmitter()
    let webContents!: Parameters<typeof startBrowserScreencast>[0]
    const dbg = Object.assign(emitter, {
      attach: () => {
        attached = true
      },
      detach: () => {
        attached = false
      },
      isAttached: () => attached,
      sendCommand: async (method: string): Promise<unknown> => {
        commands.push(method)
        if (method === 'Emulation.setDeviceMetricsOverride') {
          bumpGuestDeviceMetricsEpoch(webContents)
        }
        return {}
      }
    })
    const guest = {
      id: 91,
      debugger: dbg,
      isDestroyed: () => false,
      isCrashed: () => false,
      isOffscreen: () => false,
      getType: () => 'webview',
      getZoomFactor: () => 1
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the WebContents subset read by startBrowserScreencast.
    webContents = guest as unknown as Parameters<typeof startBrowserScreencast>[0]

    await expect(
      startBrowserScreencast(webContents, {
        format: 'jpeg',
        ...DESKTOP_BUDGET,
        ...DESKTOP_VIEWPORT,
        holdPaint: () => () => {},
        onFrame: () => true
      })
    ).rejects.toThrow(/concurrent viewport change/i)
    expect(commands).not.toContain('Page.startScreencast')
    expect(commands).toContain('Emulation.clearDeviceMetricsOverride')
  })

  it('bounds offscreen capture pre-wait plus multi-attempt viewport retries and best-effort visibleSize inside the 10s viewer confirm timeout (STA-21756)', async () => {
    vi.useFakeTimers()
    try {
      // Case 1: 4s pre-wait + 1s gate + hung best-effort setVisibleSize must still confirm under 10s.
      const hungCapture1 = createDeferred<unknown>()
      const hungVisibleSize = createDeferred<unknown>()
      let stallVisibleSize = false
      const first = await setupPageWithBinaryControl({
        isOffscreen: true,
        onCapturePage: () => hungCapture1.promise,
        onSendCommand: (method) => {
          if (method === 'Emulation.setVisibleSize' && stallVisibleSize) {
            return hungVisibleSize.promise
          }
          return undefined
        }
      })

      await vi.advanceTimersByTimeAsync(0)
      stallVisibleSize = true
      first.sendUpdateViewport({ viewportWidth: 1200, viewportHeight: 800, requestId: 71 })
      await vi.advanceTimersByTimeAsync(8_500)
      expect(first.emitted).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 1200,
        viewportHeight: 800,
        deviceScaleFactor: 1,
        mobile: false,
        requestId: 71
      })
      hungCapture1.resolve(null)
      hungVisibleSize.resolve({})
      leaveScreencastPage(first.page, 'sub-desktop', first.session)
      await vi.advanceTimersByTimeAsync(5_500)
      await first.session.done

      // Case 2: 4s pre-wait + 1s gate + slow contended retry attempts must fail closed inside the 8s shared budget (< 10s confirm timeout).
      const hungCapture2 = createDeferred<unknown>()
      let delayMetrics = false
      let targetGuest: Parameters<typeof bumpGuestDeviceMetricsEpoch>[0] | null = null
      const second = await setupPageWithBinaryControl({
        isOffscreen: true,
        onCapturePage: () => hungCapture2.promise,
        onSendCommand: (method) => {
          if (method === 'Emulation.setDeviceMetricsOverride' && delayMetrics) {
            return new Promise((resolve) => {
              setTimeout(() => {
                if (targetGuest) {
                  bumpGuestDeviceMetricsEpoch(targetGuest)
                }
                resolve({})
              }, 2_500)
            })
          }
          return undefined
        }
      })
      targetGuest = second.webContents

      await vi.advanceTimersByTimeAsync(0)
      delayMetrics = true
      second.sendUpdateViewport({ viewportWidth: 1200, viewportHeight: 800, requestId: 72 })
      await vi.advanceTimersByTimeAsync(8_500)
      expect(second.emitted).toContainEqual(
        expect.objectContaining({ type: 'viewportUpdateFailed', requestId: 72 })
      )
      expect(second.emitted.some((event) => event.type === 'viewportUpdated')).toBe(false)

      hungCapture2.resolve(null)
      leaveScreencastPage(second.page, 'sub-desktop', second.session)
      await vi.advanceTimersByTimeAsync(5_500)
      await second.session.done

      // Case 3: A coalesced reemulate (e.g. a later resize/clamp while queued behind an exclusive job) must not extend the first caller's 8s budget past 10s.
      const slowScreenshot = createDeferred<unknown>()
      const stalledMetrics = createDeferred<unknown>()
      let blockScreenshot = false
      let blockMetrics = false
      const third = await setupPageWithBinaryControl({
        isOffscreen: false,
        onSendCommand: (method) => {
          if (method === 'Page.captureScreenshot' && blockScreenshot) {
            return slowScreenshot.promise
          }
          if (method === 'Emulation.setDeviceMetricsOverride' && blockMetrics) {
            return stalledMetrics.promise
          }
          return undefined
        }
      })

      blockScreenshot = true
      third.session.emitCleanFrame(91)
      await vi.advanceTimersByTimeAsync(0)
      blockMetrics = true
      third.sendUpdateViewport({ viewportWidth: 1100, viewportHeight: 750, requestId: 73 })
      // Coalesce a second queued update at t+3s while Page.captureScreenshot holds the queue.
      await vi.advanceTimersByTimeAsync(3_000)
      third.sendUpdateViewport({ viewportWidth: 1120, viewportHeight: 760, requestId: 74 })
      // Release the screenshot at t+4s; the coalesced update must still time out at t+8s (not t+11s).
      await vi.advanceTimersByTimeAsync(1_000)
      slowScreenshot.resolve({ data: createJpegBase64(800, 600) })
      await vi.advanceTimersByTimeAsync(4_500)
      expect(third.emitted).toContainEqual(
        expect.objectContaining({ type: 'viewportUpdateFailed', requestId: 74 })
      )

      stalledMetrics.resolve({})
      leaveScreencastPage(third.page, 'sub-desktop', third.session)
      await vi.advanceTimersByTimeAsync(0)
      await third.session.done
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects or retries viewport confirmation when main-frame navigation or renderer loss invalidates metrics mid-apply (STA-21763, STA-21968)', async () => {
    let remainingNavInvalidations = 0
    let remainingRendererGone = 0
    let emitInPlaceNav = false
    let emitSubframeNav = false
    let fireGuestEvent: ((event: string, ...args: unknown[]) => void) | null = null
    const {
      page,
      session,
      commands,
      emitted,
      sentFrames,
      emitDebuggerMessage,
      emitGuestEvent,
      sendUpdateViewport
    } = await setupPageWithBinaryControl({
      isOffscreen: true,
      onSendCommand: (method) => {
        if (method === 'Emulation.setDeviceMetricsOverride') {
          if (remainingNavInvalidations > 0) {
            remainingNavInvalidations -= 1
            fireGuestEvent?.('did-start-navigation', {
              url: 'https://example.com/nav',
              isSameDocument: false,
              isMainFrame: true
            })
          } else if (remainingRendererGone > 0) {
            remainingRendererGone -= 1
            fireGuestEvent?.('render-process-gone', {}, { reason: 'crashed' })
          } else if (emitInPlaceNav) {
            emitInPlaceNav = false
            fireGuestEvent?.('did-start-navigation', {
              url: 'https://example.com/#hash',
              isSameDocument: true,
              isMainFrame: true
            })
          } else if (emitSubframeNav) {
            emitSubframeNav = false
            fireGuestEvent?.('did-start-navigation', {
              url: 'https://example.com/iframe',
              isSameDocument: false,
              isMainFrame: false
            })
          }
        }
        return undefined
      }
    })
    fireGuestEvent = emitGuestEvent

    // Persistent main-frame navigation mid-apply must fail closed without committing lanes or emitting viewportUpdated.
    remainingNavInvalidations = 10
    sendUpdateViewport({ viewportWidth: 900, viewportHeight: 700, requestId: 81 })
    await vi.waitFor(() => {
      expect(emitted).toContainEqual(
        expect.objectContaining({ type: 'viewportUpdateFailed', requestId: 81 })
      )
    })
    expect(emitted.some((event) => event.type === 'viewportUpdated')).toBe(false)
    expect(page.appliedViewport).toBeNull()

    // Live frame at prior 800x600 size must not be relabeled to the unconfirmed 900x700 target.
    const framesBefore = sentFrames.length
    emitDebuggerMessage('Page.screencastFrame', {
      data: createJpegBase64(800, 600),
      sessionId: 301,
      metadata: { deviceWidth: 800, deviceHeight: 600, pageScaleFactor: 1, offsetTop: 0 }
    })
    await vi.waitFor(() => {
      expect(sentFrames.length).toBeGreaterThan(framesBefore)
    })
    expect(decodeBrowserScreencastFrame(sentFrames.at(-1)!)?.metadata).toMatchObject({
      deviceWidth: 800,
      deviceHeight: 600
    })

    // Persistent render-process-gone mid-apply must also fail closed without confirming.
    remainingNavInvalidations = 0
    remainingRendererGone = 10
    sendUpdateViewport({ viewportWidth: 920, viewportHeight: 720, requestId: 82 })
    await vi.waitFor(() => {
      expect(emitted).toContainEqual(
        expect.objectContaining({ type: 'viewportUpdateFailed', requestId: 82 })
      )
    })
    expect(emitted.some((event) => event.type === 'viewportUpdated')).toBe(false)

    // A single transient navigation mid-apply retries and confirms on the next attempt.
    remainingRendererGone = 0
    remainingNavInvalidations = 1
    const metricsBeforeTransient = commands.filter(
      (cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride'
    ).length
    sendUpdateViewport({ viewportWidth: 960, viewportHeight: 740, requestId: 83 })
    await vi.waitFor(() => {
      expect(emitted).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 960,
        viewportHeight: 740,
        deviceScaleFactor: 1,
        mobile: false,
        requestId: 83
      })
    })
    expect(
      commands.filter((cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride').length -
        metricsBeforeTransient
    ).toBe(2)

    // In-place (hash) navigation mid-apply must not invalidate or force a retry.
    emitInPlaceNav = true
    const metricsBeforeInPlace = commands.filter(
      (cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride'
    ).length
    sendUpdateViewport({ viewportWidth: 1024, viewportHeight: 768, requestId: 84 })
    await vi.waitFor(() => {
      expect(emitted).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 1024,
        viewportHeight: 768,
        deviceScaleFactor: 1,
        mobile: false,
        requestId: 84
      })
    })
    expect(
      commands.filter((cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride').length -
        metricsBeforeInPlace
    ).toBe(1)

    // Subframe navigation mid-apply must not invalidate or force a retry.
    emitSubframeNav = true
    const metricsBeforeSubframe = commands.filter(
      (cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride'
    ).length
    sendUpdateViewport({ viewportWidth: 1080, viewportHeight: 780, requestId: 85 })
    await vi.waitFor(() => {
      expect(emitted).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 1080,
        viewportHeight: 780,
        deviceScaleFactor: 1,
        mobile: false,
        requestId: 85
      })
    })
    expect(
      commands.filter((cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride').length -
        metricsBeforeSubframe
    ).toBe(1)

    leaveScreencastPage(page, 'sub-desktop', session)
    await session.done
  })

  it('settles viewport updates on the 8s budget timer when blocked behind a serialized update queue, rolls back unapplied metrics, and allows fresh retries (STA-21967)', async () => {
    vi.useFakeTimers()
    try {
      const firstBudgetRestart = createDeferred<unknown>()
      const secondBudgetRestart = createDeferred<unknown>()
      let startScreencastCalls = 0
      let gateStartScreencast = false
      const { page, session, commands, emitted, sentFrames, sendUpdateViewport } =
        await setupPageWithBinaryControl({
          isOffscreen: false,
          onSendCommand: (method) => {
            if (method === 'Page.startScreencast' && gateStartScreencast) {
              startScreencastCalls += 1
              return startScreencastCalls === 1
                ? firstBudgetRestart.promise
                : secondBudgetRestart.promise
            }
            return undefined
          }
        })

      const metricsBefore = commands.filter(
        (cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride'
      ).length
      gateStartScreencast = true
      const budget1 = session.firstLane.updateFrameBudget({
        ...DESKTOP_BUDGET,
        maxWidth: 1920
      })
      const budget2 = session.firstLane.updateFrameBudget({
        ...DESKTOP_BUDGET,
        maxWidth: 1600
      })
      await vi.advanceTimersByTimeAsync(0)
      sendUpdateViewport({ viewportWidth: 1100, viewportHeight: 750, requestId: 91 })

      // Advance 6s, release budget1 so budget2 holds pendingUpdate past the 8s viewport deadline.
      await vi.advanceTimersByTimeAsync(6_000)
      firstBudgetRestart.resolve({})
      await vi.advanceTimersByTimeAsync(2_000)

      // At t=8s, the queued viewport update must fail closed via its budget timer while pendingUpdate is still blocked.
      expect(emitted).toContainEqual(
        expect.objectContaining({ type: 'viewportUpdateFailed', requestId: 91 })
      )
      expect(
        commands.filter((cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride').length
      ).toBe(metricsBefore)

      // Drain pendingUpdate before retrying: the timed-out 1100x750 must never be applied and rolled-back options must keep clean frames at 800x600.
      await vi.advanceTimersByTimeAsync(2_000)
      secondBudgetRestart.resolve({})
      await Promise.all([budget1, budget2])
      await vi.advanceTimersByTimeAsync(300)

      const widthsAfterDrain = commands
        .filter((cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride')
        .slice(metricsBefore)
        .map((cmd) => cmd.params?.width)
      expect(widthsAfterDrain).not.toContain(1100)
      expect(emitted.some((event) => event.type === 'viewportUpdated')).toBe(false)

      session.emitCleanFrame(94)
      await vi.advanceTimersByTimeAsync(0)
      const cleanFrameAfterTimeout = sentFrames
        .map((bytes) => decodeBrowserScreencastFrame(bytes))
        .find((frame) => frame?.metadata.cleanMark === 94)
      expect(cleanFrameAfterTimeout?.metadata).toMatchObject({
        deviceWidth: 800,
        deviceHeight: 600,
        cleanMark: 94
      })

      // A fresh retry after timeout must get a new batch and confirm 1140x760.
      sendUpdateViewport({ viewportWidth: 1140, viewportHeight: 760, requestId: 92 })
      await vi.advanceTimersByTimeAsync(0)
      expect(emitted).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 1140,
        viewportHeight: 760,
        deviceScaleFactor: 1,
        mobile: false,
        requestId: 92
      })
      const appliedWidths = commands
        .filter((cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride')
        .slice(metricsBefore)
        .map((cmd) => cmd.params?.width)
      expect(appliedWidths).not.toContain(1100)
      expect(appliedWidths.at(-1)).toBe(1140)

      leaveScreencastPage(page, 'sub-desktop', session)
      await vi.advanceTimersByTimeAsync(0)
      await session.done
    } finally {
      vi.useRealTimers()
    }
  })

  it('carries viewer deadline across guest-view clamp retries and keeps the guest-view limit on timeout rollback (STA-21967)', async () => {
    vi.useFakeTimers()
    try {
      let stalledFirstMetrics: ReturnType<typeof createDeferred<unknown>> | null = null
      let stalledClampMetrics: ReturnType<typeof createDeferred<unknown>> | null = null
      let gatePhase: 'none' | 'first' | 'clamp' = 'none'
      const {
        page,
        session,
        commands,
        emitted,
        sentFrames,
        emitDebuggerMessage,
        sendUpdateViewport
      } = await setupPageWithBinaryControl({
        isOffscreen: false,
        onSendCommand: (method) => {
          if (method === 'Emulation.setDeviceMetricsOverride') {
            if (gatePhase === 'first') {
              gatePhase = 'clamp'
              stalledFirstMetrics = createDeferred<unknown>()
              return stalledFirstMetrics.promise
            }
            if (gatePhase === 'clamp') {
              gatePhase = 'none'
              stalledClampMetrics = createDeferred<unknown>()
              return stalledClampMetrics.promise
            }
          }
          return undefined
        }
      })

      // Request 95 asks for 1200x800 mobile=true while the embedder webview later shrinks to 640x480 at t=7.5s.
      const metricsBefore = commands.filter(
        (cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride'
      ).length
      gatePhase = 'first'
      sendUpdateViewport({ viewportWidth: 1200, viewportHeight: 800, mobile: true, requestId: 95 })
      await vi.advanceTimersByTimeAsync(7_500)
      expect(stalledFirstMetrics).not.toBeNull()

      // Live frame reports 640x480 guest view: clamp supersedes request 95's in-flight apply while inheriting its t=8s deadline.
      emitDebuggerMessage('Page.screencastFrame', {
        data: createJpegBase64(640, 480),
        sessionId: 401,
        metadata: { deviceWidth: 640, deviceHeight: 480, pageScaleFactor: 1, offsetTop: 0 }
      })

      // At t=7.8s, the first apply finishes superseded and chains onto the clamp retry, which stalls past t=8s.
      await vi.advanceTimersByTimeAsync(300)
      stalledFirstMetrics!.resolve({})
      await vi.advanceTimersByTimeAsync(0)
      expect(stalledClampMetrics).not.toBeNull()

      // At t=8s, the inherited deadline expires: request 95 fails closed and cancels the clamp retry before it can apply at t=9s.
      await vi.advanceTimersByTimeAsync(200)
      expect(emitted).toContainEqual(
        expect.objectContaining({ type: 'viewportUpdateFailed', requestId: 95 })
      )

      // Even when the stalled clamp CDP call resolves at t=9s, mobile=true must not confirm and rollback must keep the 640x480 guest limit.
      await vi.advanceTimersByTimeAsync(1_000)
      stalledClampMetrics!.resolve({})
      await vi.advanceTimersByTimeAsync(300)
      expect(emitted.some((event) => event.type === 'viewportUpdated')).toBe(false)

      session.emitCleanFrame(96)
      await vi.advanceTimersByTimeAsync(0)
      const cleanFrame = sentFrames
        .map((bytes) => decodeBrowserScreencastFrame(bytes))
        .find((frame) => frame?.metadata.cleanMark === 96)
      expect(cleanFrame?.metadata).toMatchObject({
        deviceWidth: 640,
        deviceHeight: 480,
        cleanMark: 96
      })
      const postTimeoutMetrics = commands
        .filter((cmd) => cmd.method === 'Emulation.setDeviceMetricsOverride')
        .slice(metricsBefore)
      expect(postTimeoutMetrics.at(-1)?.params).toMatchObject({
        width: 640,
        height: 480,
        mobile: false
      })

      // Positive path: a clamp retry finishing within the viewer's original 8s budget still confirms viewportUpdated.
      gatePhase = 'first'
      stalledFirstMetrics = null
      stalledClampMetrics = null
      sendUpdateViewport({ viewportWidth: 1200, viewportHeight: 800, mobile: true, requestId: 97 })
      await vi.advanceTimersByTimeAsync(1_000)
      emitDebuggerMessage('Page.screencastFrame', {
        data: createJpegBase64(600, 450),
        sessionId: 402,
        metadata: { deviceWidth: 600, deviceHeight: 450, pageScaleFactor: 1, offsetTop: 0 }
      })
      await vi.advanceTimersByTimeAsync(100)
      stalledFirstMetrics!.resolve({})
      await vi.advanceTimersByTimeAsync(0)
      stalledClampMetrics!.resolve({})
      await vi.advanceTimersByTimeAsync(0)
      expect(emitted).toContainEqual({
        type: 'viewportUpdated',
        viewportWidth: 1200,
        viewportHeight: 800,
        deviceScaleFactor: 1,
        mobile: true,
        requestId: 97
      })

      // Poll-phase race: a guest-view clamp arriving after the 8s deadline (before the budget timer runs) must reject instead of falsely confirming.
      gatePhase = 'first'
      stalledFirstMetrics = null
      stalledClampMetrics = null
      sendUpdateViewport({ viewportWidth: 1280, viewportHeight: 860, mobile: false, requestId: 98 })
      await vi.advanceTimersByTimeAsync(0)
      expect(stalledFirstMetrics).not.toBeNull()
      vi.setSystemTime(Date.now() + 8_000)
      emitDebuggerMessage('Page.screencastFrame', {
        data: createJpegBase64(520, 390),
        sessionId: 403,
        metadata: { deviceWidth: 520, deviceHeight: 390, pageScaleFactor: 1, offsetTop: 0 }
      })
      stalledFirstMetrics!.resolve({})
      await vi.advanceTimersByTimeAsync(0)
      expect(emitted).toContainEqual(
        expect.objectContaining({ type: 'viewportUpdateFailed', requestId: 98 })
      )
      expect(
        emitted.some((event) => event.type === 'viewportUpdated' && event.requestId === 98)
      ).toBe(false)

      leaveScreencastPage(page, 'sub-desktop', session)
      await vi.advanceTimersByTimeAsync(0)
      await session.done
    } finally {
      vi.useRealTimers()
    }
  })
})
