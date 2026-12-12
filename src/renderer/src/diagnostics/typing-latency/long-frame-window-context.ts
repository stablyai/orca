/** Window state per long frame: tells compositor/occlusion waits apart from input stalls. Reads only on record, no polling. */
import type { FrameMainWindowState } from '../../../../shared/diagnostics/frame-window-state'
import { isLinuxUserAgent } from '@/app-shell/platform/user-agent-platform'

const MAIN_STATE_MIN_FRAME_MS = 250
const PENDING_MAIN_LIMIT = 32
const TRANSITION_LIMIT = 8

type Occlusion = 'occluded' | 'not-occluded' | 'unknown'

type Transition<T> = { at: number; value: T }

export type LongFrameWindowContext = {
  /** State when the frame started, rebuilt from transitions; the observer only runs after the frame ends. */
  visibilityAtStart: DocumentVisibilityState
  focusedAtStart: boolean
  visibilityAtRecord: DocumentVisibilityState
  focusedAtRecord: boolean
  /** ms before frame start of the last change; null when none since capture start. */
  lastVisibilityChangeMs: number | null
  lastFocusChangeMs: number | null
  /** Changes between frame start and record time, ms from frame start. */
  laterChanges: { kind: 'visibility' | 'focus'; atMs: number; value: string }[]
  /** 'pending' until main answers; null below the frame threshold or when main can't be read. */
  main:
    | (FrameMainWindowState & { readAfterFrameEndMs: number; occlusion: Occlusion })
    | 'pending'
    | null
}

type FrameSpan = { startTime: number; durationMs: number; windowContext: LongFrameWindowContext }

export type LongFrameWindowContextTracker = {
  capture: (startTime: number) => LongFrameWindowContext
  attachMain: (frame: FrameSpan) => void
  /** Resolves when no main read is queued or in flight. */
  settled: () => Promise<void>
  dispose: () => void
}

/** Electron has no occlusion API; Chromium's native occlusion tracking hides a covered, visible, unminimized window on macOS and Windows. */
function inferOcclusion(
  state: FrameMainWindowState,
  visibility: DocumentVisibilityState
): Occlusion {
  const win = state.window
  if (
    !win ||
    isLinuxUserAgent() ||
    !win.backgroundThrottling ||
    !win.isVisible ||
    win.isMinimized
  ) {
    return 'unknown'
  }
  return visibility === 'hidden' ? 'occluded' : 'not-occluded'
}

function trackTransitions<T>(initial: T): {
  push: (at: number, value: T) => void
  valueAt: (time: number) => T
  lastBefore: (time: number) => number | null
  after: (time: number) => Transition<T>[]
} {
  const list: Transition<T>[] = []
  let baseline = initial
  return {
    push: (at, value) => {
      list.push({ at, value })
      if (list.length > TRANSITION_LIMIT) {
        baseline = list.shift()!.value
      }
    },
    valueAt: (time) => list.findLast((entry) => entry.at <= time)?.value ?? baseline,
    lastBefore: (time) => list.findLast((entry) => entry.at <= time)?.at ?? null,
    after: (time) => list.filter((entry) => entry.at > time)
  }
}

export function trackLongFrameWindowContext(): LongFrameWindowContextTracker {
  const visibility = trackTransitions<DocumentVisibilityState>(document.visibilityState)
  const focus = trackTransitions<boolean>(document.hasFocus())
  const onVisibility = (event: Event): void => {
    visibility.push(event.timeStamp, document.visibilityState)
  }
  // Why: window blur also fires when focus moves into an iframe; hasFocus() stays true then.
  const onFocus = (event: Event): void => {
    const focused = document.hasFocus()
    if (focused !== focus.valueAt(Number.POSITIVE_INFINITY)) {
      focus.push(event.timeStamp, focused)
    }
  }
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('focus', onFocus)
  window.addEventListener('blur', onFocus)

  const pendingMain: FrameSpan[] = []
  let inFlight: Promise<void> | null = null
  const readMain = (): void => {
    const read = window.api?.diagnostics?.readFrameWindowState
    if (inFlight || pendingMain.length === 0) {
      return
    }
    const batch = pendingMain.splice(0)
    if (!read) {
      batch.forEach((frame) => (frame.windowContext.main = null))
      return
    }
    inFlight = read()
      .then((state) => {
        const occlusion = inferOcclusion(state, document.visibilityState)
        const readAtPerf = state.readAt - performance.timeOrigin
        for (const frame of batch) {
          const readAfterFrameEndMs = Math.round(readAtPerf - (frame.startTime + frame.durationMs))
          frame.windowContext.main = { ...state, readAfterFrameEndMs, occlusion }
        }
      })
      .catch(() => batch.forEach((frame) => (frame.windowContext.main = null)))
      .finally(() => {
        inFlight = null
        readMain()
      })
  }

  return {
    capture: (startTime) => ({
      visibilityAtStart: visibility.valueAt(startTime),
      focusedAtStart: focus.valueAt(startTime),
      visibilityAtRecord: document.visibilityState,
      focusedAtRecord: document.hasFocus(),
      lastVisibilityChangeMs: relativeTo(visibility.lastBefore(startTime), startTime),
      lastFocusChangeMs: relativeTo(focus.lastBefore(startTime), startTime),
      laterChanges: [
        ...visibility.after(startTime).map((entry) => ({
          kind: 'visibility' as const,
          atMs: Math.round(entry.at - startTime),
          value: entry.value
        })),
        ...focus.after(startTime).map((entry) => ({
          kind: 'focus' as const,
          atMs: Math.round(entry.at - startTime),
          value: entry.value ? 'focused' : 'blurred'
        }))
      ],
      main: null
    }),
    attachMain: (frame) => {
      if (frame.durationMs < MAIN_STATE_MIN_FRAME_MS) {
        return
      }
      if (pendingMain.length >= PENDING_MAIN_LIMIT) {
        pendingMain.shift()!.windowContext.main = null
      }
      frame.windowContext.main = 'pending'
      pendingMain.push(frame)
      readMain()
    },
    settled: async () => {
      while (inFlight) {
        await inFlight
      }
    },
    // Why: queued reads still drain after stop so a stop-then-report capture keeps main state.
    dispose: () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onFocus)
    }
  }
}

function relativeTo(at: number | null, startTime: number): number | null {
  return at === null ? null : Math.round(at - startTime)
}
