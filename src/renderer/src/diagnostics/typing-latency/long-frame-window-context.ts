/** Window state per long frame: tells compositor/occlusion waits apart from input stalls. Reads only on record, no polling. */
import type { FrameMainWindowState } from '../../../../shared/diagnostics/frame-window-state'
import { isMacUserAgent } from '@/app-shell/platform/user-agent-platform'

const MAIN_STATE_MIN_FRAME_MS = 250

type WindowEventType = 'visibilitychange' | 'focus' | 'blur'

export type LongFrameWindowContext = {
  visibilityState: DocumentVisibilityState
  hasFocus: boolean
  /** Negative ms relative to frame start; null when none was seen since capture start. */
  lastVisibilityChangeMs: number | null
  lastFocusMs: number | null
  lastBlurMs: number | null
  eventsDuringFrame: WindowEventType[]
  /** Read asynchronously from main after the frame was recorded; null below the frame threshold. */
  main: (FrameMainWindowState & { readAfterFrameEndMs: number; occlusion: Occlusion }) | null
}

type Occlusion = 'occluded' | 'not-occluded' | 'unknown'

/** Electron exposes no occlusion API; on macOS, Chromium's occlusion tracking hides a visible, unminimized window. */
function inferOcclusion(
  state: FrameMainWindowState,
  visibility: DocumentVisibilityState
): Occlusion {
  const win = state.window
  if (!win || !isMacUserAgent() || !win.backgroundThrottling || !win.isVisible || win.isMinimized) {
    return 'unknown'
  }
  return visibility === 'hidden' ? 'occluded' : 'not-occluded'
}

type FrameSpan = { startTime: number; durationMs: number; windowContext: LongFrameWindowContext }

export type LongFrameWindowContextTracker = {
  capture: (startTime: number, durationMs: number) => LongFrameWindowContext
  attachMain: (frame: FrameSpan) => void
  dispose: () => void
}

const EVENT_HISTORY_LIMIT = 16

export function trackLongFrameWindowContext(): LongFrameWindowContextTracker {
  const events: { type: WindowEventType; at: number }[] = []
  const onEvent = (event: Event): void => {
    events.push({ type: event.type as WindowEventType, at: event.timeStamp })
    if (events.length > EVENT_HISTORY_LIMIT) {
      events.shift()
    }
  }
  document.addEventListener('visibilitychange', onEvent)
  window.addEventListener('focus', onEvent)
  window.addEventListener('blur', onEvent)

  const pendingMain: FrameSpan[] = []
  let mainReadInFlight = false
  const readMain = (): void => {
    const read = window.api?.diagnostics?.readFrameWindowState
    if (mainReadInFlight || pendingMain.length === 0 || !read) {
      return
    }
    mainReadInFlight = true
    const batch = pendingMain.splice(0)
    void read()
      .then((state) => {
        const readAtPerf = state.readAt - performance.timeOrigin
        for (const frame of batch) {
          frame.windowContext.main = {
            ...state,
            readAfterFrameEndMs: Math.round(readAtPerf - (frame.startTime + frame.durationMs)),
            occlusion: inferOcclusion(state, frame.windowContext.visibilityState)
          }
        }
      })
      .catch(() => undefined)
      .finally(() => {
        mainReadInFlight = false
        readMain()
      })
  }

  const lastBefore = (types: readonly WindowEventType[], startTime: number): number | null => {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i]
      if (types.includes(event.type) && event.at <= startTime) {
        return Math.round(event.at - startTime)
      }
    }
    return null
  }

  return {
    capture: (startTime, durationMs) => ({
      visibilityState: document.visibilityState,
      hasFocus: document.hasFocus(),
      lastVisibilityChangeMs: lastBefore(['visibilitychange'], startTime),
      lastFocusMs: lastBefore(['focus'], startTime),
      lastBlurMs: lastBefore(['blur'], startTime),
      eventsDuringFrame: events
        .filter((event) => event.at > startTime && event.at <= startTime + durationMs)
        .map((event) => event.type),
      main: null
    }),
    attachMain: (frame) => {
      if (frame.durationMs < MAIN_STATE_MIN_FRAME_MS) {
        return
      }
      pendingMain.push(frame)
      readMain()
    },
    dispose: () => {
      document.removeEventListener('visibilitychange', onEvent)
      window.removeEventListener('focus', onEvent)
      window.removeEventListener('blur', onEvent)
      pendingMain.length = 0
    }
  }
}
