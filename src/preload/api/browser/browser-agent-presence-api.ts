import type {
  BrowserAgentActivityEvent,
  BrowserAgentCursorEvent,
  BrowserAgentViewportEvent
} from '#shared/browser/automation/browser-agent-activity-contract'
import type { DesktopBrowserBridgeHostNotice } from '#shared/browser/client-hosting/desktop-browser-bridge-host-control-contract'
import type {
  BrowserAgentPreviewCaptureArgs,
  BrowserAgentPreviewFrame
} from '#shared/browser/automation/browser-agent-preview-contract'
import type { BrowserScreencastHostViewportEvent } from '#shared/browser/runtime/runtime-browser-screencast-contracts'

/** window.api.browser members through which main shows an agent driving a page. */
export type BrowserAgentPresenceApi = {
  /** Main asks the pane to keep the user's focus through an agent press; `ready` answers it. */
  onAgentInputFocusGuard: (
    callback: (data: { browserPageId: string; token: string; active: boolean }) => void
  ) => () => void
  agentInputFocusGuardReady: (token: string, composing: boolean) => void
  /** Main marks the pages an agent drives; the tab strip badges them. */
  onAgentActivity: (callback: (data: BrowserAgentActivityEvent) => void) => () => void
  /** A downscaled still of a page an agent drives now; null when it is idle or not this window's. */
  captureAgentPreview?: (
    args: BrowserAgentPreviewCaptureArgs
  ) => Promise<BrowserAgentPreviewFrame | null>
  /** Main shows the agent's pointer before its input; `agentCursorArrived` answers awaited moves. */
  onAgentCursor: (callback: (data: BrowserAgentCursorEvent) => void) => () => void
  agentCursorArrived: (sequence: number) => void
  /** The pane sizes its page box to an agent's viewport, as a preset does. */
  onAgentViewportApplied?: (callback: (data: BrowserAgentViewportEvent) => void) => () => void
  /** The pane sizes its webview box to an active screencast viewport so wider clients aren't cropped. */
  onScreencastViewportApplied?: (
    callback: (data: BrowserScreencastHostViewportEvent) => void
  ) => () => void
  reportHostDevicePixelRatio?: (ratio: number) => void
  reportScreencastFitScale?: (guestId: number, scale: number) => void
  screencastViewportReady?: (token: string) => void
  /** Main says, once per SSH host, that the host started controlling a browser tab. */
  onRemoteHostControlNotice?: (
    callback: (notice: DesktopBrowserBridgeHostNotice) => void
  ) => () => void
  /** Detaches the host from desktop browser tabs until Orca restarts or the host is re-enabled. */
  stopRemoteHostControl?: (targetId: string) => Promise<void>
  /** Turns the host's browser-control setting off; false when the host's settings are Orca's own. */
  disallowRemoteHostControl?: (targetId: string) => Promise<boolean>
}
