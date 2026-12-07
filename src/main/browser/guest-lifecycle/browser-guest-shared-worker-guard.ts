import { join } from 'node:path'
import { app, webContents, type Session, type WebContents, type WebFrameMain } from 'electron'
import { BROWSER_SHARED_WORKER_GUARD_PRELOAD_FILE } from '../../../shared/browser/guest-lifecycle/browser-guest-shared-worker-guard'
import { installBrowserGuestSharedWorkerGuard } from '../../../preload/browser/workers/browser-guest-shared-worker-guard'
import { resolveMainBundleDir } from '../../worker-threads/worker-thread-entry-path'

const poisoned = new WeakSet<Session>()
const guarded = new WeakSet<WebContents>()
const SCRIPT = `(${installBrowserGuestSharedWorkerGuard.toString()})()`
let hooked = false

export const isWebviewGuestWebContents = (c: Pick<WebContents, 'getType'>): boolean =>
  typeof c.getType === 'function' && c.getType() === 'webview'

const inject = (f: WebFrameMain): void => {
  try {
    void (!f.isDestroyed() && f.executeJavaScript(SCRIPT).catch(() => {}))
  } catch {}
}

const guardIf = (c: WebContents, match: (s: Session) => boolean): void => {
  try {
    if (!c.isDestroyed() && !guarded.has(c) && match(c.session)) {
      guarded.add(c)
      // Preloads skip about:blank subframes; inject on frame-created for frames not reached synchronously.
      const onFrame = (_e: Electron.Event, { frame: f }: { frame: WebFrameMain | null }) =>
        void (f && (inject(f), f.once('dom-ready', () => inject(f))))
      c.on('frame-created', onFrame)
      c.mainFrame?.framesInSubtree.forEach(inject)
    }
  } catch {}
}

/** Guards isolated SharedWorker calls after a guest noopener popup marks the partition is_guest=true (#56961). */
export function markBrowserSessionGuestPartitionPoisoned(s: Session): void {
  if (!poisoned.has(s)) {
    poisoned.add(s)
    if (!hooked) {
      hooked = true
      app.on('web-contents-created', (_e, c) => guardIf(c, (sess) => poisoned.has(sess)))
    }
    // Frame-only: a service-worker preload crashes the renderer during GC (electron#52310).
    const filePath = join(resolveMainBundleDir(__dirname), BROWSER_SHARED_WORKER_GUARD_PRELOAD_FILE)
    s.registerPreloadScript({ id: 'orca-browser-shared-worker-guard', type: 'frame', filePath })
    webContents.getAllWebContents().forEach((c) => guardIf(c, (sess) => sess === s))
  }
}
