import { join } from 'node:path'
import { webContents, type Session, type WebContents } from 'electron'
import { BROWSER_SHARED_WORKER_GUARD_PRELOAD_FILE } from '../../../shared/browser/guest-lifecycle/browser-guest-shared-worker-guard'
import { installBrowserGuestSharedWorkerGuard } from '../../../preload/browser/workers/browser-guest-shared-worker-guard'
import { resolveMainBundleDir } from '../../worker-threads/worker-thread-entry-path'

const PRELOAD_ID = 'orca-browser-shared-worker-guard'
const poisonedSessions = new WeakSet<Session>()
const INSTALL_GUARD_SCRIPT = `(${installBrowserGuestSharedWorkerGuard.toString()})()`

export function isWebviewGuestWebContents(contents: Pick<WebContents, 'getType'>): boolean {
  return typeof contents.getType === 'function' && contents.getType() === 'webview'
}

/** Guards isolated SharedWorker calls after a guest noopener popup marks the partition is_guest=true (#56961). */
export function markBrowserSessionGuestPartitionPoisoned(browserSession: Session): void {
  if (poisonedSessions.has(browserSession)) {
    return
  }
  poisonedSessions.add(browserSession)
  // Resolve without existsSync so runtime popup handling never blocks the main thread.
  const filePath = join(resolveMainBundleDir(__dirname), BROWSER_SHARED_WORKER_GUARD_PRELOAD_FILE)
  // Frame-only: a service-worker preload crashes the renderer during GC (electron#52310).
  browserSession.registerPreloadScript({ id: PRELOAD_ID, type: 'frame', filePath })
  for (const contents of webContents.getAllWebContents()) {
    try {
      if (contents.isDestroyed() || contents.session !== browserSession) {
        continue
      }
      for (const frame of contents.mainFrame.framesInSubtree) {
        void frame.executeJavaScript(INSTALL_GUARD_SCRIPT).catch(() => {})
      }
    } catch {
      // Best-effort: skip frames tearing down concurrently.
    }
  }
}
