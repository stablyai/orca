import type { RuntimeMobileTerminalTheme } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { DEFAULT_TERMINAL_THEME } from '../terminal-webview-html/theme'

/** The terminal's own ground from its first frame: its document paints it only once that has loaded. */
export function terminalFrameStyle(terminalTheme: RuntimeMobileTerminalTheme | undefined) {
  return {
    flex: 1,
    backgroundColor: terminalTheme?.theme.background || DEFAULT_TERMINAL_THEME.background
  }
}
