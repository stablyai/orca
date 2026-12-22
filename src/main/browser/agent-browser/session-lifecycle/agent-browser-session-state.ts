import type { ChildProcess } from 'node:child_process'
import type { AgentBrowserOfflineState } from '../protocol/agent-browser-offline'
import type { CdpWsProxy } from '../../cdp/transport/cdp-ws-proxy'

export type SessionState = {
  proxy: CdpWsProxy
  cdpEndpoint: string
  consecutiveTimeouts: number
  // Only routes confirmed by the current helper.
  activeInterceptPatterns: Set<string>
  activeCapture: boolean
  // Detect idle daemon retirement from the gap between commands.
  lastCommandAt: number
  // Revalidate after queue delay, when the tab may have disappeared.
  webContentsId: number
  activeProcess: ChildProcess | null
  // agent-browser keeps the `snapshot --delta` baseline in this session's daemon.
  hasDeltaBaseline?: boolean
  offline?: AgentBrowserOfflineState
  // True while `exec frame` has scoped agent-browser to a child iframe; clears on cross-document did-navigate or `frame main`.
  scopedToChildFrame?: boolean
  clearChildFrameNavListener?: () => void
}
