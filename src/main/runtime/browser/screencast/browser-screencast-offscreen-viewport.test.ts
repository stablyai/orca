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
})
