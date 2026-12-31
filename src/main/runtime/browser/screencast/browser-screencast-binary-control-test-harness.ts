import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { expect, vi } from 'vitest'
import { encodeBrowserScreencastUpdateViewport } from '#shared/browser/screencast/browser-screencast-protocol'
import type { BrowserScreencastResult } from '#shared/browser/runtime/runtime-browser-contracts'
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
import { createScreencastLane, screencastLaneViewers } from './browser-screencast-page-lanes'

export const TINY_JPEG_BASE64 = Buffer.from([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff,
  0xd9
]).toString('base64')

export function createJpegBase64(width: number, height: number): string {
  return Buffer.from([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x01,
    0x01,
    0x11,
    0x00,
    0xff,
    0xd9
  ]).toString('base64')
}

export type RecordedCdpCommand = {
  method: string
  params: Record<string, unknown> | undefined
  sessionId: string | undefined
}

export type Deferred<T = void> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

export function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type FakeScreencastGuestHooks = {
  isOffscreen?: boolean
  onHoldPaint?: () => () => void
  onSendCommand?: (
    method: string,
    params: Record<string, unknown> | undefined,
    sessionId: string | undefined
  ) => Promise<unknown> | undefined
  onCapturePage?: (rect: {
    x: number
    y: number
    width: number
    height: number
  }) => Promise<unknown>
}

function createFakeScreencastGuest(hooks?: FakeScreencastGuestHooks) {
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
      if (method === 'Page.getFrameTree') {
        return { frameTree: { frame: { id: 'main' } } }
      }
      if (method === 'Page.createIsolatedWorld') {
        return { executionContextId: 7 }
      }
      if (method === 'Page.captureScreenshot') {
        return { data: TINY_JPEG_BASE64 }
      }
      return {}
    }
  })

  const guestEmitter = new EventEmitter()
  const fakeGuest = Object.assign(guestEmitter, {
    id: 77,
    debugger: dbg,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    isCrashed: () => false,
    isOffscreen: () => hooks?.isOffscreen === true,
    getType: () => (hooks?.isOffscreen ? 'offscreen' : 'webview'),
    getZoomFactor: () => 1,
    ...(hooks?.onCapturePage ? { capturePage: hooks.onCapturePage } : {})
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the WebContents subset read by startBrowserScreencast.
  const webContents = fakeGuest as unknown as Parameters<typeof startBrowserScreencast>[0]
  return {
    webContents,
    commands,
    emitDebuggerMessage: (method: string, params: unknown, sessionId?: string) =>
      emitter.emit('message', {}, method, params, sessionId),
    emitGuestEvent: (event: string, ...args: unknown[]) => guestEmitter.emit(event, ...args)
  }
}

export const DESKTOP_VIEWPORT: BrowserScreencastViewport = {
  viewportWidth: 800,
  viewportHeight: 600,
  deviceScaleFactor: 1,
  mobile: false
}

export const DESKTOP_BUDGET: BrowserScreencastFrameBudget = {
  quality: 70,
  maxWidth: 3840,
  maxHeight: 2160,
  everyNthFrame: 1,
  minFrameIntervalMs: 16
}

export const SECOND_LANE_BUDGET: BrowserScreencastFrameBudget = {
  quality: 70,
  maxWidth: 1440,
  maxHeight: 900,
  everyNthFrame: 1,
  minFrameIntervalMs: 50
}

export async function setupPageWithBinaryControl(hooks?: FakeScreencastGuestHooks) {
  const { webContents, commands, emitDebuggerMessage, emitGuestEvent } =
    createFakeScreencastGuest(hooks)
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
    holdPaint: hooks?.onHoldPaint ?? (() => () => {}),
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
  const sentFrames: Uint8Array<ArrayBufferLike>[] = []
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  const subscriber: ActiveBrowserScreencastSubscriber = {
    sendBinary: (bytes) => {
      sentFrames.push(bytes)
      return true
    },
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
  if (!hooks?.onCapturePage) {
    await vi.waitFor(() => {
      expect(commands.some((cmd) => cmd.method === 'Page.captureScreenshot')).toBe(true)
    })
  }

  return {
    webContents,
    page,
    session,
    commands,
    emitted,
    sentFrames,
    emitDebuggerMessage,
    emitGuestEvent,
    sendUpdateViewport: (viewport: {
      viewportWidth: number
      viewportHeight: number
      deviceScaleFactor?: number
      mobile?: boolean
      requestId?: number
    }) => {
      onBinaryMessage!(
        encodeBrowserScreencastUpdateViewport({
          viewportWidth: viewport.viewportWidth,
          viewportHeight: viewport.viewportHeight,
          deviceScaleFactor: viewport.deviceScaleFactor ?? 1,
          mobile: viewport.mobile ?? false,
          maxWidth: 3840,
          maxHeight: 2160,
          ...(viewport.requestId !== undefined ? { requestId: viewport.requestId } : {})
        })
      )
    }
  }
}
