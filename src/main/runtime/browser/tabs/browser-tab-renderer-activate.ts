import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import {
  MAX_BROWSER_TAB_READINESS_WAIT_MS,
  MIN_BROWSER_TAB_REPLY_TIMEOUT_MS
} from './browser-target-window'

const TAB_ACTIVATE_TIMEOUT_MS = 10_000
const TAB_ACTIVATE_READINESS_WAIT_MS = Math.min(
  MAX_BROWSER_TAB_READINESS_WAIT_MS,
  TAB_ACTIVATE_TIMEOUT_MS - MIN_BROWSER_TAB_REPLY_TIMEOUT_MS
)

/** Asks the renderer, which owns Topo's tab model, to make one browser page the active tab. */
export async function activateBrowserTabInRenderer(
  windowId: number,
  browserPageId: string
): Promise<void> {
  const desktop = getRuntimeDesktopSurface()
  let remainingTimeoutMs = TAB_ACTIVATE_TIMEOUT_MS
  if (desktop.whenBrowserTabsReady && !desktop.isBrowserTabsReady?.(windowId)) {
    const deadline = Date.now() + TAB_ACTIVATE_TIMEOUT_MS
    const ready = await desktop.whenBrowserTabsReady(windowId, TAB_ACTIVATE_READINESS_WAIT_MS)
    if (!ready && !desktop.hasLiveRenderer(windowId)) {
      throw new Error('renderer_unavailable')
    }
    remainingTimeoutMs = Math.min(TAB_ACTIVATE_TIMEOUT_MS, Math.max(0, deadline - Date.now()))
    if (remainingTimeoutMs <= 0) {
      throw new Error('Tab activation timed out')
    }
  }
  const reply = await desktop.requestRenderer<{
    requestId: string
    error?: string
  }>(windowId, {
    channel: 'browser:requestTabActivate',
    replyChannel: 'browser:tabActivateReply',
    payload: { browserPageId },
    timeoutMs: remainingTimeoutMs,
    timeoutMessage: 'Tab activation timed out'
  })
  if (reply.error) {
    throw new Error(reply.error)
  }
}
