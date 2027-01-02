import { join } from 'node:path'
import { app, webContents, type Session, type WebContents, type WebFrameMain } from 'electron'
import {
  BROWSER_SHARED_WORKER_GUARD_PRELOAD_FILE as PRELOAD_FILE,
  BROWSER_SHARED_WORKER_POISONED_CHANNEL as POISONED_CH
} from '#shared/browser/guest-lifecycle/browser-guest-shared-worker-guard'
import { installBrowserGuestSharedWorkerGuard } from '../../../preload/browser/workers/browser-guest-shared-worker-guard'
import { resolveMainBundleDir } from '../../worker-threads/worker-thread-entry-path'

const [poisoned, guarded] = [new WeakSet<Session>(), new WeakSet<WebContents>()]
const SCRIPT = `(${installBrowserGuestSharedWorkerGuard.toString()})(() => true)`
let hooked = false

export const isWebviewGuestWebContents = (c: Pick<WebContents, 'getType'>): boolean =>
  typeof c.getType === 'function' && c.getType() === 'webview'

const notify = (f: WebFrameMain): void => {
  try {
    void (!f.isDestroyed() && (f.send(POISONED_CH), f.executeJavaScript(SCRIPT).catch(() => {})))
  } catch {}
}
const guardIf = (c: WebContents, target?: Session): void => {
  try {
    const match = target ? c.session === target : poisoned.has(c.session)
    if (
      !c.isDestroyed() &&
      !(typeof c.getType === 'function' && c.getType() === 'remote') &&
      !guarded.has(c) &&
      match
    ) {
      guarded.add(c)
      // Preloads skip about:blank subframes; notify and inject on frame-created as fallback.
      c.on(
        'frame-created',
        (_e, { frame: f }) => void (f && (notify(f), f.once('dom-ready', () => notify(f))))
      )
      c.mainFrame?.framesInSubtree.forEach(notify)
    }
  } catch {}
}

/** Guards isolated SharedWorker calls after a guest noopener popup marks the partition is_guest=true (#56961). */
export function markBrowserSessionGuestPartitionPoisoned(s: Session): void {
  if (!poisoned.has(s)) {
    poisoned.add(s)
    if (!hooked && typeof app?.on === 'function') {
      hooked = true
      app.on('web-contents-created', (_e, c) => guardIf(c))
    }
    // Frame-only: a service-worker preload crashes the renderer during GC (electron#52310).
    if (typeof s.registerPreloadScript === 'function') {
      const filePath = join(resolveMainBundleDir(__dirname), PRELOAD_FILE)
      s.registerPreloadScript({ id: 'orca-browser-shared-worker-guard', type: 'frame', filePath })
    }
    webContents?.getAllWebContents?.().forEach((c) => guardIf(c, s))
  }
}
