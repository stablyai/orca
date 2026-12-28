import type { TerminalWebViewHandle } from './terminal-webview-contract'
import type { TerminalWebViewCommand } from './terminal-webview-messages'

type TerminalViewCommands = Pick<
  TerminalWebViewHandle,
  'stopScroll' | 'resetZoom' | 'cancelSelect' | 'doSelectAll' | 'find' | 'clearFind'
>

// Commands that change what the reader sees, never the PTY bytes, so they need no write ordering.
export function terminalViewCommands(
  postMessage: (msg: TerminalWebViewCommand) => void
): TerminalViewCommands {
  return {
    stopScroll() {
      postMessage({ type: 'stop-scroll' })
    },
    resetZoom() {
      postMessage({ type: 'reset-zoom' })
    },
    cancelSelect() {
      postMessage({ type: 'cancel-select' })
    },
    doSelectAll() {
      postMessage({ type: 'do-select-all' })
    },
    find(query, direction, incremental, search) {
      postMessage({ type: 'find', query, direction, incremental, search })
    },
    clearFind(search) {
      postMessage({ type: 'clear-find', search })
    }
  }
}
