import { BrowserError } from '../../../browser/browser-error'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { captureRemoteCliBrowserRevocation } from '../../desktop-browser-bridge/remote-cli-browser-scope'

/** Asks the renderer, which owns Orca's tab model, to close one browser page. */
export async function closeBrowserTabInRenderer(
  windowId: number,
  tabId: string | null,
  worktreeId: string | undefined,
  options?: { allowClientHosted?: boolean; skipReadinessWait?: boolean }
): Promise<void> {
  // Capture at entry so a revocation that landed during the caller's owner
  // resolution (skipReadinessWait) is also seen at dispatch time.
  const assertNotRevoked = captureRemoteCliBrowserRevocation()
  const desktop = getRuntimeDesktopSurface()
  if (!options?.skipReadinessWait && desktop.whenBrowserTabsReady) {
    await desktop.whenBrowserTabsReady(windowId, 10_000)
  }
  assertNotRevoked()
  const reply = await desktop.requestRenderer<{
    requestId: string
    error?: string
    code?: 'browser_tab_not_found'
  }>(windowId, {
    channel: 'browser:requestTabClose',
    replyChannel: 'browser:tabCloseReply',
    // Why: pass worktreeId so the renderer scopes the close correctly instead of falling back to the globally active tab in the wrong worktree.
    payload: {
      tabId,
      worktreeId,
      ...(options?.allowClientHosted ? { allowClientHosted: true } : {})
    },
    timeoutMs: 10_000,
    timeoutMessage: 'Tab close timed out'
  })
  if (reply.error) {
    throw reply.code === 'browser_tab_not_found'
      ? new BrowserError('browser_tab_not_found', reply.error)
      : new Error(reply.error)
  }
}
