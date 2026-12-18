import { BrowserError } from '../../../browser/browser-error'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { captureRemoteCliBrowserRevocation } from '../../desktop-browser-bridge/remote-cli-browser-scope'

/** Asks the renderer, which owns Topo's tab model, to close one browser page. */
export async function closeBrowserTabInRenderer(
  windowId: number,
  tabId: string | null,
  worktreeId: string | undefined,
  options?: { allowClientHosted?: boolean; skipReadinessWait?: boolean }
): Promise<void> {
  const assertNotRevoked = captureRemoteCliBrowserRevocation()
  const desktop = getRuntimeDesktopSurface()
  let rendererReady = true
  if (!options?.skipReadinessWait && desktop.whenBrowserTabsReady) {
    rendererReady = await desktop.whenBrowserTabsReady(windowId, 10_000)
  }
  assertNotRevoked()
  if (!rendererReady) {
    // Why: the readiness wait already spent the bounded failure budget, so
    // dispatching would add a second reply timeout for a renderer that never
    // became ready. Extension closes surface this error; the failed-open
    // cleanup caller already catches it and rethrows the original open error.
    throw new Error('No renderer window became ready in time')
  }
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
