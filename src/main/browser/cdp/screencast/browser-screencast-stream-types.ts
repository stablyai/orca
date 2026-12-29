import type {
  BrowserScreencastFormat,
  BrowserScreencastFrameMetadata
} from '#shared/browser/screencast/browser-screencast-protocol'
import type { CapturePaintHold } from '../debugger/guest-paint-hold'

export type BrowserScreencastOptions = {
  format: BrowserScreencastFormat
  quality: number
  maxWidth: number
  maxHeight: number
  /** When set, a still may exceed the live dimensions if it fits this encoded byte limit. */
  maxStillFrameBytes?: number
  viewportWidth?: number
  viewportHeight?: number
  deviceScaleFactor?: number
  mobile?: boolean
  fitMobileViewport?: boolean
  everyNthFrame: number
  minFrameIntervalMs: number
  onFrame: (bytes: Uint8Array<ArrayBufferLike>, stillImageBytes?: number) => boolean | void
  onLaneError?: (message: string) => void
  /** True while a viewer holds frames its link cannot take yet; lowers quality during motion. */
  isViewerBacklogged?: () => boolean
  onEvent?: (event: BrowserScreencastEvent) => void
  onError?: (message: string) => void
  /** Why no first frame came, when the owner knows; otherwise the stream reports a plain timeout. */
  noFrameMessage?: () => string | undefined
  holdPaint: CapturePaintHold
  /** The compositor's density, independent of the emulated page DPR; offscreen hosts default to 1. */
  readHostDeviceScaleFactor?: () => number
  watchHostDeviceScaleFactor?: (listener: () => void) => () => void
  /** Sizes an embedder-bounded webview's hosting box to match the requested screencast viewport; returns false if undelivered. */
  setHostViewport?: (
    size: { width: number; height: number } | null,
    options?: { deadlineAt?: number; restorePreset?: boolean }
  ) => Promise<boolean | void>
}

export type BrowserScreencastViewport = Pick<
  BrowserScreencastOptions,
  'viewportWidth' | 'viewportHeight' | 'deviceScaleFactor' | 'mobile' | 'fitMobileViewport'
>

export type BrowserScreencastFrameBudget = Pick<
  BrowserScreencastOptions,
  | 'quality'
  | 'maxWidth'
  | 'maxHeight'
  | 'maxStillFrameBytes'
  | 'everyNthFrame'
  | 'minFrameIntervalMs'
>

export type BrowserScreencastLaneViewers = Pick<
  BrowserScreencastOptions,
  'onFrame' | 'onLaneError' | 'isViewerBacklogged'
>

/** One encoding of the page's frames at its own size, quality and pace, for the viewers that share them. */
export type BrowserScreencastLane = {
  updateFrameBudget: (budget: BrowserScreencastFrameBudget) => Promise<void>
  stop: () => void
}

export type BrowserScreencastCleanFrameOptions = {
  signal?: AbortSignal
  timeoutMs?: number
}

export type BrowserScreencastSession = {
  stop: () => void
  done: Promise<void>
  updateViewport: (viewport: BrowserScreencastViewport) => Promise<void>
  /** True when `viewport` is still the live applied override at the current guest device-metrics epoch. */
  isViewportApplied?: (viewport: BrowserScreencastViewport) => boolean
  /** Sends every active lane a frame captured from now on, tagged with the mark. Resolves true only when every active lane emitted it. */
  emitCleanFrame: (
    cleanMark: number,
    options?: BrowserScreencastCleanFrameOptions
  ) => Promise<boolean>
  /** The lane opened from the start options. */
  firstLane: BrowserScreencastLane
  openLane: (
    budget: BrowserScreencastFrameBudget,
    viewers: BrowserScreencastLaneViewers
  ) => Promise<BrowserScreencastLane>
}

export type BrowserScreencastEvent =
  | {
      type: 'dialog'
      dialogType: string
      message: string
      defaultPromptText: string
      origin: string | null
    }
  | { type: 'dialogClosed' }

export type PendingScreencastFrame = {
  metadata: BrowserScreencastFrameMetadata
  image: Uint8Array
  sharpStill?: boolean
  sessionId?: number
  rawBase64?: string
  rawMetadata?: BrowserScreencastFrameMetadata
}

export type ScreencastImageSize = {
  width: number
  height: number
}
