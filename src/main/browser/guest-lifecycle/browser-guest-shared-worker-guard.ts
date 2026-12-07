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

function injectGuardIntoFrame(frame: WebFrameMain): void {
  try {
    if (!frame.isDestroyed()) {
      void frame.executeJavaScript(INSTALL_GUARD_SCRIPT).catch(() => {})
    }
  } catch {}
}

function attachGuardToWebContents(contents: WebContents): void {
  try {
    if (contents.isDestroyed() || guardedWebContents.has(contents)) {
      return
    }
    guardedWebContents.add(contents)
    // Preloads do not run in about:blank subframes; inject on frame-created for frames not reached synchronously.
    contents.on('frame-created', (_event, { frame }) => {
      if (!frame) {
        return
      }
      injectGuardIntoFrame(frame)
      frame.once('dom-ready', () => injectGuardIntoFrame(frame))
    })
    for (const frame of contents.mainFrame?.framesInSubtree ?? []) {
      injectGuardIntoFrame(frame)
    }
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
    app.on('web-contents-created', (_event, contents) => {
      try {
        if (!contents.isDestroyed() && poisonedSessions.has(contents.session)) {
          attachGuardToWebContents(contents)
        }
      } catch {}
    })
  }
  // Resolve without existsSync so runtime popup handling never blocks the main thread.
  const filePath = join(resolveMainBundleDir(__dirname), BROWSER_SHARED_WORKER_GUARD_PRELOAD_FILE)
  // Frame-only: a service-worker preload crashes the renderer during GC (electron#52310).
  browserSession.registerPreloadScript({ id: PRELOAD_ID, type: 'frame', filePath })
  for (const contents of webContents.getAllWebContents()) {
    try {
      if (!contents.isDestroyed() && contents.session === browserSession) {
        attachGuardToWebContents(contents)
      }
    } catch {}
  }
}
