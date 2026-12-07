import { join } from 'node:path'
import { webContents, type Session, type WebContents } from 'electron'
import {
  BROWSER_GUEST_SHARED_WORKER_GUARD_CHANNEL,
  BROWSER_SHARED_WORKER_GUARD_PRELOAD_FILE
} from '../../../shared/browser/guest-lifecycle/browser-guest-shared-worker-guard'
import { resolveMainBundleDir } from '../../worker-threads/worker-thread-entry-path'

const PRELOAD_ID = 'orca-browser-shared-worker-guard'
const poisonedSessions = new WeakSet<Session>()

export function isWebviewGuestWebContents(contents: Pick<WebContents, 'getType'>): boolean {
  return typeof contents.getType === 'function' && contents.getType() === 'webview'
}

/**
 * Records that Chromium marked `browserSession`'s default StoragePartition as `is_guest=true`
 * (via WebContentsImpl::CreateNewWindow -> SiteInstance::CreateForGuest on a guest noopener open).
 * Guards cross-origin isolated SharedWorker calls in this session so Chromium cannot SIGTRAP (#56961).
 */
export function markBrowserSessionGuestPartitionPoisoned(browserSession: Session): void {
  if (poisonedSessions.has(browserSession)) {
    return
  }
  poisonedSessions.add(browserSession)
  try {
    if (typeof browserSession.registerPreloadScript === 'function') {
      const filePath = join(
        resolveMainBundleDir(__dirname),
        BROWSER_SHARED_WORKER_GUARD_PRELOAD_FILE
      )
      // Frame-only: a service-worker preload crashes the renderer during GC (electron#52310).
      browserSession.registerPreloadScript({ id: PRELOAD_ID, type: 'frame', filePath })
    }
  } catch {
    // Best-effort: unit test doubles may pass minimal sessions.
  }
  if (typeof webContents?.getAllWebContents !== 'function') {
    return
  }
  for (const contents of webContents.getAllWebContents()) {
    try {
      if (contents.isDestroyed() || contents.session !== browserSession) {
        continue
      }
      for (const frame of contents.mainFrame.framesInSubtree) {
        frame.send(BROWSER_GUEST_SHARED_WORKER_GUARD_CHANNEL)
      }
    } catch {
      // Best-effort: skip frames tearing down concurrently.
    }
  }
}
