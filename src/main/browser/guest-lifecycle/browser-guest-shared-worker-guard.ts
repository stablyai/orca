import { join } from 'node:path'
import { app, webContents, type Session, type WebContents, type WebFrameMain } from 'electron'
import { BROWSER_SHARED_WORKER_GUARD_PRELOAD_FILE } from '../../../shared/browser/guest-lifecycle/browser-guest-shared-worker-guard'
import { installBrowserGuestSharedWorkerGuard } from '../../../preload/browser/workers/browser-guest-shared-worker-guard'
import { resolveMainBundleDir } from '../../worker-threads/worker-thread-entry-path'

const PRELOAD_ID = 'orca-browser-shared-worker-guard'
const poisonedSessions = new WeakSet<Session>()
const guardedWebContents = new WeakSet<WebContents>()
const INSTALL_GUARD_SCRIPT = `(${installBrowserGuestSharedWorkerGuard.toString()})()`
let webContentsCreatedHooked = false

export function isWebviewGuestWebContents(contents: Pick<WebContents, 'getType'>): boolean {
  return typeof contents.getType === 'function' && contents.getType() === 'webview'
}

const inject = (frame: WebFrameMain): void => {
  try {
    if (!frame.isDestroyed()) {
      void frame.executeJavaScript(INSTALL_GUARD_SCRIPT).catch(() => {})
    }
  } catch {}
}

const guardIf = (contents: WebContents, match: (s: Session) => boolean): void => {
  try {
    if (contents.isDestroyed() || guardedWebContents.has(contents) || !match(contents.session)) {
      return
    }
    guardedWebContents.add(contents)
    // Preloads skip about:blank subframes; inject on frame-created for frames not reached synchronously.
    contents.on('frame-created', (_e, { frame }) => {
      if (frame) {
        inject(frame)
        frame.once('dom-ready', () => inject(frame))
      }
    })
    contents.mainFrame?.framesInSubtree.forEach(inject)
  } catch {}
}

/** Guards isolated SharedWorker calls after a guest noopener popup marks the partition is_guest=true (#56961). */
export function markBrowserSessionGuestPartitionPoisoned(browserSession: Session): void {
  if (poisonedSessions.has(browserSession)) {
    return
  }
  poisonedSessions.add(browserSession)
  if (!webContentsCreatedHooked) {
    webContentsCreatedHooked = true
    app.on('web-contents-created', (_e, c) => guardIf(c, (s) => poisonedSessions.has(s)))
  }
  // Frame-only: a service-worker preload crashes the renderer during GC (electron#52310).
  const filePath = join(resolveMainBundleDir(__dirname), BROWSER_SHARED_WORKER_GUARD_PRELOAD_FILE)
  browserSession.registerPreloadScript({ id: PRELOAD_ID, type: 'frame', filePath })
  for (const c of webContents.getAllWebContents()) {
    guardIf(c, (s) => s === browserSession)
  }
}
