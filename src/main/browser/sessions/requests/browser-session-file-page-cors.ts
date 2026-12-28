import type { Session } from 'electron'

const filePageCorsHoldsBySession = new WeakMap<Session, number>()
const filePageCorsWatchersBySession = new WeakMap<Session, Set<() => void>>()

function notifyFilePageCorsWatchers(session: Session): void {
  const watchers = filePageCorsWatchersBySession.get(session)
  if (!watchers) {
    return
  }
  for (const watcher of watchers) {
    watcher()
  }
}

export function hasBrowserSessionFilePageCors(session: Session): boolean {
  return (filePageCorsHoldsBySession.get(session) ?? 0) > 0
}

export function watchBrowserSessionFilePageCors(
  session: Session,
  onChange: () => void
): () => void {
  let watchers = filePageCorsWatchersBySession.get(session)
  if (!watchers) {
    watchers = new Set()
    filePageCorsWatchersBySession.set(session, watchers)
  }
  watchers.add(onChange)
  return () => {
    watchers.delete(onChange)
    if (watchers.size === 0) {
      filePageCorsWatchersBySession.delete(session)
    }
  }
}

export function acquireBrowserSessionFilePageGate(
  session: Session,
  holdGate: (sess: Session) => () => void,
  holdHeadersReceived: (sess: Session) => () => void
): () => void {
  const releaseGate = holdGate(session)
  const releaseCors = acquireBrowserSessionFilePageCors(session, holdHeadersReceived)
  return () => {
    releaseCors()
    releaseGate()
  }
}

function acquireBrowserSessionFilePageCors(
  session: Session,
  holdHeadersReceived: (sess: Session) => () => void
): () => void {
  const previous = filePageCorsHoldsBySession.get(session) ?? 0
  filePageCorsHoldsBySession.set(session, previous + 1)
  if (previous === 0) {
    notifyFilePageCorsWatchers(session)
  }
  const releaseHeaders = holdHeadersReceived(session)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    releaseHeaders()
    const remaining = (filePageCorsHoldsBySession.get(session) ?? 1) - 1
    if (remaining > 0) {
      filePageCorsHoldsBySession.set(session, remaining)
    } else {
      filePageCorsHoldsBySession.delete(session)
      notifyFilePageCorsWatchers(session)
    }
  }
}

export function isFilePageCrossOriginFetch(details: {
  url: string
  resourceType?: string
  initiatorOrigin?: string
}): boolean {
  return (
    details.initiatorOrigin === 'file://' &&
    details.resourceType === 'xhr' &&
    /^https?:/i.test(details.url)
  )
}

function isFilePageCredentialedCrossOriginRequest(details: {
  url: string
  resourceType?: string
  initiatorOrigin?: string
}): boolean {
  return (
    details.initiatorOrigin === 'file://' &&
    (details.resourceType === 'xhr' ||
      details.resourceType === 'webSocket' ||
      details.resourceType === 'ping') &&
    /^(?:https?|wss?):/i.test(details.url)
  )
}

/**
 * Strips ambient cookies and sets `Origin: null` on `file://`-initiated `fetch`/`XHR`, WebSocket,
 * and `sendBeacon` requests, matching standard Chromium behavior under Electron's `file://` rules.
 */
export function sanitizeFilePageCorsRequestHeaders(
  details: { url: string; resourceType?: string; initiatorOrigin?: string },
  headers: Record<string, string>
): Record<string, string> {
  if (!isFilePageCredentialedCrossOriginRequest(details)) {
    return headers
  }
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase()
    if (lower === 'cookie' || lower === 'origin') {
      continue
    }
    next[key] = value
  }
  next.Origin = 'null'
  return next
}

/**
 * Enforces `Access-Control-Allow-Origin: *` or `null` on `file://`-initiated `fetch`/`XHR`
 * responses so local HTML previews cannot read non-CORS cross-origin or localhost responses.
 */
export function checkFilePageCorsResponseHeaders(details: {
  url: string
  resourceType?: string
  initiatorOrigin?: string
  responseHeaders?: Record<string, string[]>
}): Electron.HeadersReceivedResponse | null {
  if (!isFilePageCrossOriginFetch(details)) {
    return null
  }
  const values: string[] = []
  if (details.responseHeaders) {
    for (const [key, headerValues] of Object.entries(details.responseHeaders)) {
      if (key.toLowerCase() === 'access-control-allow-origin') {
        values.push(...headerValues)
      }
    }
  }
  if (values.length === 1) {
    const allowedOrigin = values[0]!.trim()
    if (allowedOrigin === '*' || allowedOrigin === 'null') {
      return null
    }
  }
  return { cancel: true }
}
