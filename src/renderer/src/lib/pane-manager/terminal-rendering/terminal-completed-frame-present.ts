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
  // The document timeline holds still between display frames while a paint is queued.
  let displayFrame: CSSNumberish | null = null
  let framesInDisplayFrame = 0
  let displayFrameAtOpen: CSSNumberish | null = null
  let presentedDisplayFrame: CSSNumberish | null = null
  // The write that ended by closing a frame, until something else changes or paints the screen.
  let closingWrite: string | null = null
  const element = terminal.element
  const timeline = element?.ownerDocument.timeline

  const noteWheel = (): void => {
    lastWheelAt = performance.now()
  }
  element?.addEventListener('wheel', noteWheel, { capture: true, passive: true })

  const wheelIsActive = (now: number): boolean => now - lastWheelAt <= WHEEL_ACTIVE_MS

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

  // xterm reports changes at the end of each write, including the closing one.
  const changed = onRowsNeedRefresh(terminal, () => {
    if (closingWrite !== null && readWriteBeingParsed(terminal)?.data !== closingWrite) {
      closingWrite = null
    }
  })
  const forgetFrame = (): void => {
    closingWrite = null
  }
  const painted = terminal.onRender(forgetFrame)
  // terminal.clear() reaches the screen without the parser.
  const scrolled = terminal.onScroll(forgetFrame)
  const opened = terminal.parser.registerCsiHandler(
    { prefix: '?', final: 'h' },
    guardParserHandler('completed-frame-open', (params: (number | number[])[]) => {
      if (!params.includes(SYNCHRONIZED_OUTPUT_MODE)) {
        return false
      }
      // Only the first frame to open can follow the finished one, even if it is not painted now.
      const previousWrite = closingWrite
      closingWrite = null
      if (terminal.modes.synchronizedOutputMode || terminal.buffer.active.type !== 'alternate') {
        return false
      }
      displayFrameAtOpen = null
      const now = performance.now()
      if (!wheelIsActive(now) || !hasLiveWebgl()) {
        return false
      }
      const current = timeline?.currentTime ?? null
      framesInDisplayFrame = current === displayFrame ? framesInDisplayFrame + 1 : 1
      displayFrame = current
      if (framesInDisplayFrame > MAX_FRAMES_PER_DISPLAY_FRAME) {
        restUntil = now + FLOOD_REST_MS
      }
      if (!hasQueuedPaint(terminal)) {
        return false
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
      return false
    })
  )
  const closed = terminal.parser.registerCsiHandler(
    { prefix: '?', final: 'l' },
    guardParserHandler('completed-frame-close', (params: (number | number[])[]) => {
      if (!params.includes(SYNCHRONIZED_OUTPUT_MODE)) {
        return false
      }
      if (displayFrameAtOpen !== null && timeline?.currentTime !== displayFrameAtOpen) {
        armedUntil = performance.now() + DROPPED_PAINT_MEMORY_MS
      }
      displayFrameAtOpen = null
      const write =
        changed && terminal.modes.synchronizedOutputMode && wheelIsActive(performance.now())
          ? readWriteBeingParsed(terminal)
          : null
      closingWrite = write?.data.endsWith(FRAME_CLOSE) ? write.data : null
      return false
    })
  )
  return {
    dispose(): void {
      element?.removeEventListener('wheel', noteWheel, { capture: true })
      opened.dispose()
      closed.dispose()
      changed?.dispose()
      painted.dispose()
      scrolled.dispose()
    }
  }
}
