import type { Session } from 'electron'

import {
  getProxySessionApplicationReadiness,
  isProxySessionApplicationReady
} from '../../../network/proxy-settings'
import { onProxySessionReadinessChanged } from '../../../network/proxy-session-readiness-listeners'
import {
  answerBrowserSessionBeforeRequest,
  noteBlockedMainFrame,
  holdBrowserSessionHeadersReceived
} from './browser-session-request-decisions'
import { acquireBrowserSessionFilePageGate } from './browser-session-file-page-cors'
import {
  fileLoadKey,
  fileUrlFolder,
  isAllowedBrowserFileRequest,
  resolveLocalRootForFileUrl
} from '../partition-policies/browser-session-file-protocol-guard'
import { reportBrowserSessionWebRequest } from './browser-session-web-request-observer'
import { holdBrowserSessionWebRequest } from './browser-session-web-request-owner'

// Keyed by object so proxy readiness notices find their session without a scan.
const gatedSessions = new Map<
  object,
  {
    session: Session
    release: (() => void) | null
    mode: GateMode | null
    stop: () => void
  }
>()

// 'full' sees every request; 'unspecified' only 0.0.0.0/[::] ones, so ordinary requests skip main.
type GateMode = 'full' | 'unspecified'

// Sessions whose loopback-only proxy would send 0.0.0.0/[::] to this machine: a teammate's pages.
const redirectUnspecifiedSessions = new WeakSet<Session>()

// `*://` matches only http/https, so WebSocket schemes are listed too (t3code LoopbackTunnel.ts:61-76).
const UNSPECIFIED_ADDRESS_FILTER: Electron.WebRequestFilter = {
  urls: ['http', 'https', 'ws', 'wss'].flatMap((scheme) => [
    `${scheme}://0.0.0.0/*`,
    `${scheme}://[::]/*`
  ])
}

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
  const mode: GateMode | null = needed
    ? 'full'
    : redirectUnspecifiedSessions.has(session)
      ? 'unspecified'
      : null
  if (mode === gated.mode) {
    return
  }
  gated.release?.()
  gated.release = mode === 'full' ? listen(session) : mode ? listenUnspecified(session) : null
  gated.mode = mode
}

/** A teammate's page asking for 0.0.0.0/[::] means the host's dev server (as the host's own
 *  browser reads it), not this machine: it goes to loopback, which the proxy sends to the host. */
export function redirectUnspecifiedToLoopback(url: string): Electron.CallbackResponse | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.hostname !== '0.0.0.0' && parsed.hostname !== '[::]') {
    return null
  }
  // A WebSocket handshake can't be redirected.
  if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') {
    return { cancel: true }
  }
  // Keeps the address family, as remote-browser-socks-server's listener wildcard does.
  parsed.hostname = parsed.hostname === '[::]' ? '[::1]' : '127.0.0.1'
  return { redirectURL: parsed.toString() }
}

function listenUnspecified(session: Session): () => void {
  return holdBrowserSessionWebRequest(
    session,
    'onBeforeRequest',
    (details, callback) => callback(redirectUnspecifiedToLoopback(details.url) ?? {}),
    UNSPECIFIED_ADDRESS_FILTER
  )
}

export function setBrowserSessionRedirectUnspecifiedToLoopback(
  session: Session,
  enabled: boolean
): void {
  if (enabled) {
    redirectUnspecifiedSessions.add(session)
  } else {
    redirectUnspecifiedSessions.delete(session)
  }
  refresh(session)
}

const blocked = new WeakSet<Session>()

export function cutBrowserSession(session: Session): () => void {
  blocked.add(session)
  const release = holdBrowserSessionRequestGate(session)
  return () => {
    blocked.delete(session)
    release()
  }
}

function listen(session: Session): () => void {
  return holdBrowserSessionWebRequest(session, 'onBeforeRequest', (details, callback) => {
    const cancelForProxy = () => {
      noteBlockedMainFrame(details, 'proxy')
      callback({ cancel: true })
    }
    if (blocked.has(session)) {
      return cancelForProxy()
    }
    reportBrowserSessionWebRequest(session, 'onBeforeRequest', details)
    const redirected = redirectUnspecifiedSessions.has(session)
      ? redirectUnspecifiedToLoopback(details.url)
      : null
    if (redirected) {
      callback(redirected)
      return
    }
    // Rechecked after every wait: a newer policy can start applying before the held request leaves.
    const proceed = (): void => {
      if (blocked.has(session)) {
        return cancelForProxy()
      }
      const readiness = getProxySessionApplicationReadiness(session)
      if (readiness === true) {
        answerBrowserSessionBeforeRequest(session, details, (response) =>
          blocked.has(session) && !response.cancel ? cancelForProxy() : callback(response)
        )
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
    mode: null,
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
  redirectUnspecifiedSessions.delete(session)
  gated.stop()
  gated.release?.()
}

/** Listens until released. */
export function holdBrowserSessionRequestGate(session: Session): () => void {
  const previous = gateHoldsBySession.get(session) ?? 0
  gateHoldsBySession.set(session, previous + 1)
  try {
    refresh(session)
  } catch (error) {
    if (previous > 0) {
      gateHoldsBySession.set(session, previous)
    } else {
      gateHoldsBySession.delete(session)
    }
    throw error
  }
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
      releaseHold = acquireBrowserSessionFilePageGate(
        guest.session,
        holdBrowserSessionRequestGate,
        holdBrowserSessionHeadersReceived
      )
    }
  }
  const release = (): void => {
    const done = releaseHold
    releaseHold = null
    done?.()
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
    if (pending?.key === fileLoadKey(url)) {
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
