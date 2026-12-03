import type { Session } from 'electron'

import {
  getProxySessionApplicationReadiness,
  isProxySessionApplicationReady
} from '../../../network/proxy-settings'
import { onProxySessionReadinessChanged } from '../../../network/proxy-session-readiness-listeners'
import { answerBrowserSessionBeforeRequest } from './browser-session-request-decisions'
import {
  fileUrlFolder,
  isAllowedBrowserFileRequest,
  resolveLocalRootForFileUrl
} from '../partition-policies/browser-session-file-protocol-guard'
import { reportBrowserSessionWebRequest } from './browser-session-web-request-observer'
import { holdBrowserSessionWebRequest } from './browser-session-web-request-owner'

// Keyed by object so proxy readiness notices find their session without a scan.
const gatedSessions = new Map<
  object,
  { session: Session; release: (() => void) | null; stop: () => void }
>()

// Holders that need every request seen: a profile whose extensions are still loading (their rules
// must hold requests).
const gateHoldsBySession = new Map<Session, number>()

// Last committed main-frame URL per guest; unlike getURL(), a page's pushState cannot rewrite it.
const committedUrlByGuest = new WeakMap<Electron.WebContents, string>()
// Folder of the file the user or Orca last opened in the guest; set only when that load commits.
const localRootByGuest = new WeakMap<Electron.WebContents, string>()
// In-flight load the user or Orca started (no initiator), with the root it sets once it commits.
const pendingUserFileLoadByGuest = new WeakMap<
  Electron.WebContents,
  { key: string; root: string | null }
>()

// Latest user-started load per guest: an older load's slower stat must not replace a newer entry.
const userFileLoadSequenceByGuest = new WeakMap<Electron.WebContents, number>()

// Matches a commit to its request across a fragment, a directory's trailing slash and Windows case.
function fileLoadKey(url: string): string {
  const hash = url.indexOf('#')
  const key = (hash === -1 ? url : url.slice(0, hash)).replace(/\/+$/, '')
  return process.platform === 'win32' ? key.toLowerCase() : key
}

/** Folder a file page in this guest may link within; null when the guest is not on a file page. */
export function readGuestLocalFileRoot(guest: Electron.WebContents): string | null {
  const committedUrl = committedUrlByGuest.get(guest) ?? ''
  if (!/^file:/i.test(committedUrl)) {
    return null
  }
  return localRootByGuest.get(guest) ?? fileUrlFolder(committedUrl)
}

onProxySessionReadinessChanged((proxySession) => {
  const gated = gatedSessions.get(proxySession)
  if (gated) {
    refresh(gated.session)
  }
})

/**
 * Any session listener makes every page request wait on main (Electron's per-request loader
 * gate), so the gate listens only while it can change an outcome: until the session's newest
 * proxy policy applies (requests fail closed rather than leave unproxied, including after a
 * failed or retired policy), while extensions need request decisions, and while a holder needs it.
 */
function refresh(session: Session): void {
  const gated = gatedSessions.get(session)
  if (!gated) {
    return
  }
  const needed =
    gateHoldsBySession.has(session) ||
    !isProxySessionApplicationReady(session) ||
    (session.extensions?.getAllExtensions().length ?? 0) > 0
  if (needed && !gated.release) {
    gated.release = listen(session)
  } else if (!needed && gated.release) {
    gated.release()
    gated.release = null
  }
}

function listen(session: Session): () => void {
  return holdBrowserSessionWebRequest(session, 'onBeforeRequest', (details, callback) => {
    reportBrowserSessionWebRequest(session, 'onBeforeRequest', details)
    // Rechecked after every wait: a newer policy can start applying before the held request leaves.
    const proceed = (): void => {
      const readiness = getProxySessionApplicationReadiness(session)
      if (readiness === true) {
        answerBrowserSessionBeforeRequest(session, details, callback)
      } else if (readiness === false) {
        callback({ cancel: true })
      } else {
        void readiness.then((ready) => (ready ? proceed() : callback({ cancel: true })))
      }
    }
    if (/^file:/i.test(details.url)) {
      const guest = details.webContents
      const userStarted =
        guest && details.resourceType === 'mainFrame' && details.initiatorOrigin === undefined
      // The request waits for this, so the root is known before the load can commit.
      let rootReady: Promise<unknown> = Promise.resolve()
      if (userStarted) {
        const sequence = (userFileLoadSequenceByGuest.get(guest) ?? 0) + 1
        userFileLoadSequenceByGuest.set(guest, sequence)
        rootReady = resolveLocalRootForFileUrl(details.url).then((root) => {
          if (userFileLoadSequenceByGuest.get(guest) === sequence) {
            pendingUserFileLoadByGuest.set(guest, { key: fileLoadKey(details.url), root })
          }
        })
      }
      void rootReady
        .then(() =>
          isAllowedBrowserFileRequest({
            url: details.url,
            resourceType: details.resourceType,
            initiatorOrigin: details.initiatorOrigin,
            pageUrl: (guest && committedUrlByGuest.get(guest)) ?? '',
            localRoot: (guest && localRootByGuest.get(guest)) ?? undefined
          })
        )
        .then(
          (allowed) => (allowed ? proceed() : callback({ cancel: true })),
          () => callback({ cancel: true })
        )
      return
    }
    proceed()
  })
}

export function installBrowserSessionRequestGate(session: Session): void {
  if (gatedSessions.has(session)) {
    return
  }
  const onExtensionsChanged = (): void => refresh(session)
  session.extensions?.on('extension-loaded', onExtensionsChanged)
  session.extensions?.on('extension-unloaded', onExtensionsChanged)
  gatedSessions.set(session, {
    session,
    release: null,
    stop: () => {
      session.extensions?.off('extension-loaded', onExtensionsChanged)
      session.extensions?.off('extension-unloaded', onExtensionsChanged)
    }
  })
  refresh(session)
}

export function removeBrowserSessionRequestGate(session: Session): void {
  const gated = gatedSessions.get(session)
  if (!gated) {
    return
  }
  gatedSessions.delete(session)
  gated.stop()
  gated.release?.()
}

/** Listens until released. */
export function holdBrowserSessionRequestGate(session: Session): () => void {
  gateHoldsBySession.set(session, (gateHoldsBySession.get(session) ?? 0) + 1)
  refresh(session)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const remaining = (gateHoldsBySession.get(session) ?? 1) - 1
    if (remaining > 0) {
      gateHoldsBySession.set(session, remaining)
    } else {
      gateHoldsBySession.delete(session)
    }
    refresh(session)
  }
}

/**
 * Holds the session's onBeforeRequest gate only while this guest is on a file:// URL or loading
 * one, keeping http(s):// browsing free of per-request main-process gating overhead.
 */
export function attachGuestFileProtocolRequestGate(guest: Electron.WebContents): () => void {
  let releaseHold: (() => void) | null = null
  // A started file:// load may still be in flight when another navigation commits.
  let fileLoadPending = false
  const acquire = (): void => {
    if (!releaseHold && !guest.isDestroyed() && guest.session) {
      releaseHold = holdBrowserSessionRequestGate(guest.session)
    }
  }
  const release = (): void => {
    if (releaseHold) {
      const done = releaseHold
      releaseHold = null
      done()
    }
  }
  if (!guest.isDestroyed()) {
    committedUrlByGuest.set(guest, guest.getURL())
    const root = fileUrlFolder(guest.getURL())
    if (root) {
      localRootByGuest.set(guest, root)
      acquire()
    }
  }
  const onStartNavigation = (
    details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
  ): void => {
    if (details.isMainFrame && !details.isSameDocument && /^file:/i.test(details.url)) {
      fileLoadPending = true
      acquire()
    }
  }
  const onNavigate = (_event: Electron.Event, url: string): void => {
    committedUrlByGuest.set(guest, url)
    if (!/^file:/i.test(url)) {
      localRootByGuest.delete(guest)
      if (!fileLoadPending) {
        release()
      }
      return
    }
    // Only a load the user or Orca started moves the root; a page can never widen its own.
    const pending = pendingUserFileLoadByGuest.get(guest)
    if (pending && pending.key === fileLoadKey(url)) {
      pendingUserFileLoadByGuest.delete(guest)
      if (pending.root) {
        localRootByGuest.set(guest, pending.root)
      }
    }
    acquire()
  }
  // Settles loads that never reach did-navigate: stopped, aborted, cancelled or superseded.
  const onStopLoading = (): void => {
    if (guest.isDestroyed() || guest.isLoading()) {
      return
    }
    fileLoadPending = false
    pendingUserFileLoadByGuest.delete(guest)
    if (!/^file:/i.test(committedUrlByGuest.get(guest) ?? '')) {
      release()
    }
  }
  guest.on('did-start-navigation', onStartNavigation)
  guest.on('did-navigate', onNavigate)
  guest.on('did-stop-loading', onStopLoading)
  return () => {
    release()
    committedUrlByGuest.delete(guest)
    localRootByGuest.delete(guest)
    pendingUserFileLoadByGuest.delete(guest)
    if (!guest.isDestroyed()) {
      guest.off('did-start-navigation', onStartNavigation)
      guest.off('did-navigate', onNavigate)
      guest.off('did-stop-loading', onStopLoading)
    }
  }
}
