import type { IDisposable, Terminal } from '@xterm/xterm'
import { guardParserHandler } from '@/components/terminal-pane/emulation/terminal-parser-handler-guard'
import { presentCompletedFrameNow } from './terminal-render-pause-release'

const SYNCHRONIZED_OUTPUT_MODE = 2026
const SLOW_PRESENT_MS = 64
const SLOW_PRESENT_BACKOFF = 4

/**
 * xterm paints on the next animation frame and skips that paint while DEC 2026 is open. A TUI that
 * repaints continuously has often opened its next frame by then, so the finished one never shows.
 */
export function installCompletedFramePresent(terminal: Terminal): IDisposable {
  // At most one early paint per animation frame; a hidden window gets no frames, so it stops there.
  let presented = false
  let resumeAt = Number.NEGATIVE_INFINITY
  return terminal.parser.registerCsiHandler(
    { prefix: '?', final: 'h' },
    guardParserHandler('completed-frame-present', (params: (number | number[])[]) => {
      const startedAt = performance.now()
      if (
        presented ||
        startedAt < resumeAt ||
        !params.includes(SYNCHRONIZED_OUTPUT_MODE) ||
        !presentCompletedFrameNow(terminal)
      ) {
        return false
      }
      presented = true
      requestAnimationFrame(() => {
        presented = false
        // The second frame also sees the layout cost. Slow paints back off, or heavy output would crawl.
        requestAnimationFrame(() => {
          const elapsed = performance.now() - startedAt
          if (elapsed > SLOW_PRESENT_MS) {
            resumeAt = performance.now() + elapsed * SLOW_PRESENT_BACKOFF
          }
        })
      })
      return false
    })
  )
}
