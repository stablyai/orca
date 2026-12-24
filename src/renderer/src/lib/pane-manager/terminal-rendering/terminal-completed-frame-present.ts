import type { IDisposable, Terminal } from '@xterm/xterm'
import { guardParserHandler } from '@/components/terminal-pane/emulation/terminal-parser-handler-guard'
import { presentCompletedFrameNow } from './terminal-render-pause-release'

const SYNCHRONIZED_OUTPUT_MODE = 2026
// Below one 120 Hz refresh, so a burst of frames cannot paint more often than the display.
const MIN_PRESENT_INTERVAL_MS = 8

/**
 * xterm paints on the next animation frame and skips that paint while DEC 2026 is open. A TUI that
 * repaints continuously has often opened its next frame by then, so the finished one never shows.
 */
export function installCompletedFramePresent(terminal: Terminal): IDisposable {
  let lastRenderAt = Number.NEGATIVE_INFINITY
  const rendered = terminal.onRender(() => {
    lastRenderAt = performance.now()
  })
  const opened = terminal.parser.registerCsiHandler(
    { prefix: '?', final: 'h' },
    guardParserHandler('completed-frame-present', (params: (number | number[])[]) => {
      if (
        params.includes(SYNCHRONIZED_OUTPUT_MODE) &&
        performance.now() - lastRenderAt >= MIN_PRESENT_INTERVAL_MS
      ) {
        presentCompletedFrameNow(terminal)
      }
      return false
    })
  )
  return {
    dispose(): void {
      rendered.dispose()
      opened.dispose()
    }
  }
}
