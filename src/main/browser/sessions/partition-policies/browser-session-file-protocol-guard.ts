import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { holdBrowserSessionRequestGate } from '../requests/browser-session-request-gate'

export type BrowserFileWebRequest = {
  url: string
  resourceType?: string
  pageUrl?: string
}

function tryFileUrlToPath(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'file:') {
      return null
    }
    return fileURLToPath(parsed)
  } catch {
    return null
  }
}

function isInsideDirectory(directoryPath: string, targetPath: string): boolean {
  const rel = relative(directoryPath, targetPath)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function isHttpUrl(rawUrl: string): boolean {
  return /^https?:/i.test(rawUrl.trim())
}

/**
 * Prevents Electron's default file:// privileges from letting a local HTML preview read
 * arbitrary host files via fetch/XHR, cross-directory subresources/iframes, or escaping symlinks.
 */
export async function isAllowedBrowserFileRequest(
  request: BrowserFileWebRequest,
  resolveRealPath: (filePath: string) => Promise<string> = realpath
): Promise<boolean> {
  if (!/^file:/i.test(request.url)) {
    return true
  }
  const targetPath = tryFileUrlToPath(request.url)
  if (!targetPath) {
    return false
  }
  const pageUrl = request.pageUrl?.trim() ?? ''
  if (request.resourceType === 'mainFrame') {
    // Web origins must never navigate a guest to file://; direct user/host navigations are allowed.
    return !isHttpUrl(pageUrl)
  }
  // Block programmatic fetch/XHR reads on file://, matching standard Chromium/Firefox/Safari behavior.
  if (request.resourceType === 'xhr') {
    return false
  }
  const pagePath = tryFileUrlToPath(pageUrl)
  if (!pagePath) {
    return false
  }
  try {
    const [canonicalTarget, canonicalPageDir] = await Promise.all([
      resolveRealPath(targetPath),
      resolveRealPath(dirname(pagePath))
    ])
    return isInsideDirectory(canonicalPageDir, canonicalTarget)
  } catch {
    return false
  }
}

/**
 * Holds the session's onBeforeRequest gate only while this guest is on a file:// URL,
 * keeping http(s):// browsing free of per-request main-process gating overhead.
 */
export function attachGuestFileProtocolRequestGate(guest: Electron.WebContents): () => void {
  let releaseHold: (() => void) | null = null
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
  if (!guest.isDestroyed() && /^file:/i.test(guest.getURL())) {
    acquire()
  }
  const onStartNavigation = (
    _event: Electron.Event,
    url: string,
    _isInPlace: boolean,
    isMainFrame: boolean
  ): void => {
    if (isMainFrame && /^file:/i.test(url)) {
      acquire()
    }
  }
  const onNavigate = (_event: Electron.Event, url: string): void => {
    if (/^file:/i.test(url)) {
      acquire()
    } else {
      release()
    }
  }
  guest.on('did-start-navigation', onStartNavigation)
  guest.on('did-navigate', onNavigate)
  return () => {
    release()
    if (!guest.isDestroyed()) {
      guest.off('did-start-navigation', onStartNavigation)
      guest.off('did-navigate', onNavigate)
    }
  }
}
