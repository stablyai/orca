import type { IDisposable, Terminal } from '@xterm/xterm'
import { guardParserHandler } from '@/lib/pane-manager/terminal-protocol/terminal-parser-handler-guard'
import { hasQueuedTerminalOutput } from '../terminal-output/pane-terminal-output-queue-registry'
import {
  hasQueuedPaint,
  onRowsNeedRefresh,
  paintReplacementCanvasNow,
  readWriteBeingParsed
} from './terminal-render-pause-release'

const SYNCHRONIZED_OUTPUT_MODE = 2026
const FRAME_MARKER = '\x1b[?2026'
const FRAME_OPEN = `${FRAME_MARKER}h`
const FRAME_CLOSE = `${FRAME_MARKER}l`
const WHEEL_ACTIVE_MS = 250
const DROPPED_PAINT_MEMORY_MS = 500
// A TUI answering the wheel sends about one frame per display frame; a flood sends dozens.
const MAX_FRAMES_PER_DISPLAY_FRAME = 3
const FLOOD_REST_MS = 500
// Each early paint is followed by this many times its own duration without one.
const PRESENT_REST_RATIO = 3

/**
 * xterm drops its animation-frame paint while DEC 2026 is open. A fullscreen TUI redrawing at the
 * display rate can lose many in a row that way, so wheel scrolling freezes. Once a paint was lost
 * during a wheel gesture, paint the finished frame just before the next one opens.
 */
export function installCompletedFramePresent(
  terminal: Terminal,
  hasLiveWebgl: () => boolean
): IDisposable {
  let lastWheelAt = Number.NEGATIVE_INFINITY
  let armedUntil = Number.NEGATIVE_INFINITY
  let restUntil = Number.NEGATIVE_INFINITY
  let floodRestUntil = Number.NEGATIVE_INFINITY
  let observation: IDisposable | null = null
  const element = terminal.element

  let idleTimer: ReturnType<typeof setTimeout> | undefined

  const stopObserving = (): void => {
    clearTimeout(idleTimer)
    observation?.dispose()
    observation = null
  }
  const stopWhenWheelIdle = (): void => {
    const remaining = lastWheelAt + WHEEL_ACTIVE_MS - performance.now()
    if (remaining <= 0) {
      stopObserving()
    } else {
      idleTimer = setTimeout(stopWhenWheelIdle, remaining)
    }
  }

  const observeFrames = (): IDisposable | null => {
    // The document timeline holds still between display frames while a paint is queued.
    const timeline = element?.ownerDocument.timeline
    let displayFrame: CSSNumberish | null = null
    let framesInDisplayFrame = 0
    let displayFrameAtOpen: CSSNumberish | null = null
    let presentedDisplayFrame: CSSNumberish | null = null
    // The write that ended by closing a frame, until something else changes or paints the screen.
    let closingWrite: string | null = null
    const forgetFrame = (): void => {
      closingWrite = null
    }

    // xterm reports changes at the end of each write, including the closing one.
    const changed = onRowsNeedRefresh(terminal, () => {
      if (closingWrite !== null && readWriteBeingParsed(terminal)?.data !== closingWrite) {
        forgetFrame()
      }
    })
    if (!changed) {
      return null
    }

    // Opening at the very start of the next write means the screen is exactly the finished frame.
    const nextFrameHasOnlyBegun = (previousWrite: string | null): boolean => {
      const write = readWriteBeingParsed(terminal)
      return (
        previousWrite !== null &&
        write !== null &&
        write.isLast &&
        write.data !== previousWrite &&
        write.data.startsWith(FRAME_OPEN) &&
        write.data.lastIndexOf(FRAME_MARKER) === 0 &&
        !hasQueuedTerminalOutput(terminal)
      )
    }

    const frameOpens = (): void => {
      // Only the first frame to open can follow the finished one, even if it is not painted now.
      const previousWrite = closingWrite
      forgetFrame()
      if (terminal.modes.synchronizedOutputMode) {
        return
      }
      displayFrameAtOpen = null
      const now = performance.now()
      if (
        now - lastWheelAt > WHEEL_ACTIVE_MS ||
        terminal.buffer.active.type !== 'alternate' ||
        !hasLiveWebgl()
      ) {
        stopObserving()
        return
      }
      const current = timeline?.currentTime ?? null
      framesInDisplayFrame = current === displayFrame ? framesInDisplayFrame + 1 : 1
      displayFrame = current
      if (framesInDisplayFrame > MAX_FRAMES_PER_DISPLAY_FRAME) {
        floodRestUntil = now + FLOOD_REST_MS
        stopObserving()
        return
      }
      if (!hasQueuedPaint(terminal)) {
        return
      }
      displayFrameAtOpen = current
      if (
        now < armedUntil &&
        now >= restUntil &&
        presentedDisplayFrame !== current &&
        nextFrameHasOnlyBegun(previousWrite) &&
        paintReplacementCanvasNow(terminal)
      ) {
        presentedDisplayFrame = current
        const presentedAt = performance.now()
        restUntil = presentedAt + (presentedAt - now) * PRESENT_REST_RATIO
      }
    }

    const frameCloses = (): void => {
      if (displayFrameAtOpen !== null && timeline?.currentTime !== displayFrameAtOpen) {
        armedUntil = performance.now() + DROPPED_PAINT_MEMORY_MS
      }
      displayFrameAtOpen = null
      const write = terminal.modes.synchronizedOutputMode ? readWriteBeingParsed(terminal) : null
      closingWrite = write?.data.endsWith(FRAME_CLOSE) ? write.data : null
    }

    const onFrameMarker = (final: 'h' | 'l', name: string, run: () => void): IDisposable =>
      terminal.parser.registerCsiHandler(
        { prefix: '?', final },
        guardParserHandler(name, (params: (number | number[])[]) => {
          if (params.includes(SYNCHRONIZED_OUTPUT_MODE)) {
            run()
          }
          return false
        })
      )
    const disposables = [
      changed,
      terminal.onRender(forgetFrame),
      // terminal.clear() reaches the screen without the parser.
      terminal.onScroll(forgetFrame),
      onFrameMarker('h', 'completed-frame-open', frameOpens),
      onFrameMarker('l', 'completed-frame-close', frameCloses)
    ]
    return { dispose: () => disposables.forEach((disposable) => disposable.dispose()) }
  }

  // Parser hooks run on every marker, so they exist only while the wheel scrolls a fullscreen TUI.
  const noteWheel = (): void => {
    lastWheelAt = performance.now()
    if (
      observation === null &&
      lastWheelAt >= floodRestUntil &&
      terminal.buffer.active.type === 'alternate' &&
      hasLiveWebgl()
    ) {
      observation = observeFrames()
      idleTimer = setTimeout(stopWhenWheelIdle, WHEEL_ACTIVE_MS)
    }
  }
  element?.addEventListener('wheel', noteWheel, { capture: true, passive: true })
  return {
    dispose(): void {
      element?.removeEventListener('wheel', noteWheel, { capture: true })
      stopObserving()
    }
  }
}
