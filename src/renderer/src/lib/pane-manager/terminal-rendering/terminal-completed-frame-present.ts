import type { IDisposable, Terminal } from '@xterm/xterm'
import { guardParserHandler } from '@/lib/pane-manager/terminal-protocol/terminal-parser-handler-guard'
import { queuedByTerminal } from '../terminal-output/pane-terminal-output-queue-registry'
import {
  hasQueuedPaint,
  paintReplacementCanvasNow,
  readWriteBeingParsed
} from './terminal-render-pause-release'

const SYNCHRONIZED_OUTPUT_MODE = 2026
const FRAME_CLOSE = '\x1b[?2026l'
const FRAME_OPEN = '\x1b[?2026h'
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
  usesWebgl: () => boolean
): IDisposable {
  let lastWheelAt = Number.NEGATIVE_INFINITY
  let armedUntil = Number.NEGATIVE_INFINITY
  let restUntil = Number.NEGATIVE_INFINITY
  // The document timeline steps once per display frame and stands still in a hidden window.
  let displayFrame: CSSNumberish | null = null
  let framesInDisplayFrame = 0
  let displayFrameAtOpen: CSSNumberish | null = null
  let presentedDisplayFrame: CSSNumberish | null = null
  const element = terminal.element
  const timeline = element?.ownerDocument.timeline

  const noteWheel = (): void => {
    lastWheelAt = performance.now()
  }
  element?.addEventListener('wheel', noteWheel, { capture: true, passive: true })

  const canPresentAt = (now: number): boolean => {
    if (now >= armedUntil || now < restUntil || presentedDisplayFrame === displayFrameAtOpen) {
      return false
    }
    const write = readWriteBeingParsed(terminal)
    // With more output waiting, or the next frame already complete, painting now only slows it down.
    return (
      write !== null &&
      write.isLast &&
      !queuedByTerminal.has(terminal) &&
      write.data.lastIndexOf(FRAME_OPEN) > write.data.lastIndexOf(FRAME_CLOSE)
    )
  }

  const opened = terminal.parser.registerCsiHandler(
    { prefix: '?', final: 'h' },
    guardParserHandler('completed-frame-open', (params: (number | number[])[]) => {
      if (!params.includes(SYNCHRONIZED_OUTPUT_MODE)) {
        return false
      }
      displayFrameAtOpen = null
      const now = performance.now()
      if (
        now - lastWheelAt > WHEEL_ACTIVE_MS ||
        terminal.buffer.active.type !== 'alternate' ||
        !usesWebgl()
      ) {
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
      if (canPresentAt(now)) {
        presentedDisplayFrame = displayFrameAtOpen
        paintReplacementCanvasNow(terminal)
        const presentedAt = performance.now()
        restUntil = presentedAt + (presentedAt - now) * PRESENT_REST_RATIO
      }
      return false
    })
  )
  const closed = terminal.parser.registerCsiHandler(
    { prefix: '?', final: 'l' },
    guardParserHandler('completed-frame-close', (params: (number | number[])[]) => {
      if (params.includes(SYNCHRONIZED_OUTPUT_MODE) && displayFrameAtOpen !== null) {
        if (timeline?.currentTime !== displayFrameAtOpen) {
          armedUntil = performance.now() + DROPPED_PAINT_MEMORY_MS
        }
        displayFrameAtOpen = null
      }
      return false
    })
  )
  return {
    dispose(): void {
      element?.removeEventListener('wheel', noteWheel, { capture: true })
      opened.dispose()
      closed.dispose()
    }
  }
}
