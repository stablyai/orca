import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/synthetic', on: () => {}, isPackaged: false },
  BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] },
  WebContentsView: class {},
  clipboard: { writeText: () => {} },
  shell: { openExternal: () => {} },
  Menu: { buildFromTemplate: () => ({}) },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  ipcMain: { handle: () => {}, removeHandler: () => {}, on: () => {} },
  session: { fromPartition: () => ({}) },
  webContents: { fromId: () => null, getAllWebContents: () => [] }
}))

vi.mock('../../../browser/guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    holdPaintForCapture: () => () => {}
  }
}))

import { decodeBrowserScreencastFrame } from '../../../../shared/browser/screencast/browser-screencast-protocol'
import { CLEAN_FRAME_CAPTURE_BUDGET_MS } from '../../../browser/cdp/screencast/browser-screencast-clean-frame'
import { startBrowserScreencast } from '../../../browser/cdp/screencast/browser-screencast-stream'
import { RuntimeBrowserScreencasts } from './browser-screencasts'

const TINY_JPEG_BASE64 = Buffer.from([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff,
  0xd9
]).toString('base64')

afterEach(() => {
  vi.useRealTimers()
})

function createStubGuest(sendCommand: (method: string) => Promise<unknown>) {
  const emitter = new EventEmitter()
  let attached = false
  const dbg = Object.assign(emitter, {
    attach: () => {
      attached = true
    },
    detach: () => {
      attached = false
    },
    isAttached: () => attached,
    sendCommand
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements the WebContents subset read by screencast start/stream.
  const webContents = {
    id: 77,
    debugger: dbg,
    on: () => {},
    once: () => {},
    off: () => {},
    removeListener: () => {},
    isDestroyed: () => false,
    isCrashed: () => false,
    isOffscreen: () => false,
    getType: () => 'webview',
    getZoomFactor: () => 1,
    setBackgroundThrottling: () => {}
  } as unknown as WebContents
  return { webContents, emitter }
}

describe('screencast joiner replay and bounded clean-frame capture', () => {
  it('delivers the current lane frame to a sizeless same-budget joiner on a still stream', async () => {
    const { webContents, emitter } = createStubGuest(async (method) =>
      method === 'Page.captureScreenshot' ? { data: TINY_JPEG_BASE64 } : {}
    )
    const screencasts = new RuntimeBrowserScreencasts(
      { getAvailableAuthoritativeWindowId: () => null },
      {
        resolveBrowserCommandTarget: async () => ({ worktreeId: 'wt', browserPageId: 'page-1' }),
        resolveBrowserPageWebContents: () => ({ browserPageId: 'page-1', webContents })
      },
      {
        resolveClientHostedBrowserPage: async () => undefined,
        describeBrowserTab: () => ({
          browserPageId: 'page-1',
          index: 0,
          url: 'https://example.test',
          title: 'Example',
          active: true
        })
      }
    )

    const viewer1Frames: Uint8Array[] = []
    const viewer1 = await screencasts.browserScreencast(
      {
        page: 'page-1',
        format: 'jpeg',
        viewportWidth: 800,
        viewportHeight: 600,
        quality: 72,
        maxWidth: 800,
        maxHeight: 600,
        minFrameIntervalMs: 50
      },
      {
        sendBinary: (bytes) => {
          viewer1Frames.push(bytes)
          return true
        }
      }
    )
    await vi.waitFor(() => expect(viewer1Frames).toHaveLength(1))

    // Simulate pre-ready transport gate like RuntimeBrowserScreencastController.
    let viewer2Ready = false
    const viewer2Frames: Uint8Array[] = []
    const viewer2 = await screencasts.browserScreencast(
      {
        page: 'page-1',
        format: 'jpeg',
        quality: 72,
        maxWidth: 800,
        maxHeight: 600,
        minFrameIntervalMs: 50
      },
      {
        sendBinary: (bytes) => {
          if (!viewer2Ready) {
            return false
          }
          viewer2Frames.push(bytes)
          return true
        }
      }
    )
    viewer2Ready = true
    viewer2.flushPendingFrame()

    // Duplicate live frames remain suppressed while viewer 2 already received the lane's current frame.
    emitter.emit('message', {}, 'Page.screencastFrame', {
      data: TINY_JPEG_BASE64,
      sessionId: 10,
      metadata: { deviceWidth: 800, deviceHeight: 600 }
    })

    expect(viewer2Frames).toHaveLength(1)
    expect(decodeBrowserScreencastFrame(viewer2Frames[0]!)?.seq).toBe(0)

    viewer1.session.stop()
    viewer2.session.stop()
    await Promise.all([viewer1.session.done, viewer2.session.done])
  })

  it('bounds clean-frame capture under its deadline and does not leak aborted cleanMark onto later frames', async () => {
    vi.useFakeTimers()
    let releaseFirstCapture!: () => void
    let captureCalls = 0
    const { webContents } = createStubGuest(async (method) => {
      if (method === 'Page.captureScreenshot') {
        captureCalls += 1
        if (captureCalls === 1) {
          await new Promise<void>((resolve) => {
            releaseFirstCapture = resolve
          })
        }
        return { data: TINY_JPEG_BASE64 }
      }
      return {}
    })

    const emittedMarks: (number | undefined)[] = []
    const session = await startBrowserScreencast(webContents, {
      format: 'jpeg',
      quality: 72,
      maxWidth: 800,
      maxHeight: 600,
      everyNthFrame: 1,
      minFrameIntervalMs: 33,
      holdPaint: () => () => {},
      onFrame: (bytes) => {
        emittedMarks.push(decodeBrowserScreencastFrame(bytes)?.metadata.cleanMark)
        return true
      }
    })
    await Promise.resolve()

    // Queue emitCleanFrame with the remote clean-frame budget while the initial snapshot capture is hung.
    const cleanPromise = session.emitCleanFrame(7, { timeoutMs: CLEAN_FRAME_CAPTURE_BUDGET_MS })
    let settled: boolean | 'pending' = 'pending'
    void cleanPromise.then((ok) => {
      settled = ok
    })

    await vi.advanceTimersByTimeAsync(CLEAN_FRAME_CAPTURE_BUDGET_MS - 1)
    expect(settled).toBe('pending')

    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toBe(false)

    // Releasing the earlier capture later must never stamp the expired cleanMark onto any frame.
    releaseFirstCapture()
    await vi.advanceTimersByTimeAsync(500)
    expect(emittedMarks).toEqual([undefined])

    session.stop()
    await session.done
  })
})
