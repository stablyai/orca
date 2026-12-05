// What Orca's chat is to a view: its limits, its name, and where a view's log lines go.

import { resolveClientEnvironmentInfo } from '@/app-shell/platform/client-environment-info'
import type { McpAppDisplayMode } from '../../../../../shared/mcp-apps/mcp-app-protocol'
import type { McpAppHostHandlers } from '../../../../../shared/mcp-apps/mcp-app-view-actions'

export const NATIVE_CHAT_MCP_APP_VIEW_MIN_HEIGHT = 80
export const NATIVE_CHAT_MCP_APP_VIEW_MAX_HEIGHT = 800
/** Height reserved before a view reports its own, so the reply below does not jump far. */
export const NATIVE_CHAT_MCP_APP_VIEW_RESERVED_HEIGHT = 240
export const NATIVE_CHAT_MCP_APP_VIEW_DISPLAY_MODES: readonly McpAppDisplayMode[] = [
  'inline',
  'fullscreen',
  'pip'
]

/** The requests a card answers for its view; the frame answers links, sizes and logs itself. */
export type NativeChatMcpAppViewCardHandlers = Required<
  Pick<
    McpAppHostHandlers,
    'callTool' | 'readResource' | 'message' | 'updateModelContext' | 'requestDisplayMode'
  >
>

const hostInfo = { name: 'orca', version: '0.0.0' }
let versionAsked = false

/** The same object every time: its version is filled in once the app has answered. */
export function nativeChatMcpAppHostInfo(): { name: string; version: string } {
  if (!versionAsked) {
    versionAsked = true
    void resolveClientEnvironmentInfo()
      .then(({ appVersion }) => {
        if (appVersion) {
          hostInfo.version = appVersion
        }
      })
      .catch(() => undefined)
  }
  return hostInfo
}

const LOG_WINDOW_MS = 10_000
const LOG_LINES_PER_WINDOW = 20
let logWindowStart = 0
let logLines = 0

/** A view's `notifications/message`, in the developer console at its level; a noisy view is cut off. */
export function writeNativeChatMcpAppViewLog(
  view: { server: string; tool: string },
  level: string,
  data: unknown
): void {
  const now = Date.now()
  if (now - logWindowStart >= LOG_WINDOW_MS) {
    logWindowStart = now
    logLines = 0
  }
  if (logLines >= LOG_LINES_PER_WINDOW) {
    return
  }
  logLines += 1
  const label = `[mcp-app ${view.server}/${view.tool}]`
  if (level === 'error' || level === 'critical' || level === 'alert' || level === 'emergency') {
    console.error(label, data)
  } else if (level === 'warning') {
    console.warn(label, data)
  } else {
    console.debug(label, data)
  }
}
