import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'

/** Asks the renderer, which owns Topo's tab model, to make one browser page the active tab. */
export async function activateBrowserTabInRenderer(
  windowId: number,
  browserPageId: string
): Promise<void> {
  const desktop = getRuntimeDesktopSurface()
  if (desktop.whenBrowserTabsReady) {
    await desktop.whenBrowserTabsReady(windowId, 10_000)
  }
  const reply = await desktop.requestRenderer<{
    requestId: string
    error?: string
  }>(windowId, {
    channel: 'browser:requestTabActivate',
    replyChannel: 'browser:tabActivateReply',
    payload: { browserPageId },
    timeoutMs: 10_000,
    timeoutMessage: 'Tab activation timed out'
  })
  if (reply.error) {
    throw new Error(reply.error)
  }
}
