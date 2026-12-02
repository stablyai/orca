import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { net, type Session } from 'electron'

export type BrowserFileProtocolRequest = {
  url: string
  referrer?: string
  mode?: string
  destination?: string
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

async function isCanonicalTargetWithinReferrerDir(
  targetPath: string,
  referrerUrl: string,
  resolveRealPath: (filePath: string) => Promise<string>
): Promise<boolean> {
  const referrerPath = tryFileUrlToPath(referrerUrl)
  if (!referrerPath) {
    return false
  }
  try {
    const [canonicalTarget, canonicalReferrerDir] = await Promise.all([
      resolveRealPath(targetPath),
      resolveRealPath(dirname(referrerPath))
    ])
    return isInsideDirectory(canonicalReferrerDir, canonicalTarget)
  } catch {
    return false
  }
}

/**
 * Prevents Electron's default file:// privileges from letting a local HTML preview read
 * arbitrary host files via fetch/XHR, cross-directory subresources, symlinks, or window.open.
 */
export async function isAllowedBrowserFileProtocolRequest(
  request: BrowserFileProtocolRequest,
  resolveRealPath: (filePath: string) => Promise<string> = realpath
): Promise<boolean> {
  const targetPath = tryFileUrlToPath(request.url)
  if (!targetPath) {
    return false
  }
  const referrer = request.referrer?.trim() ?? ''
  const isTopLevelNavigation = request.mode === 'navigate' && request.destination === 'document'
  if (isTopLevelNavigation) {
    // Direct host/user navigations (address bar, Open Preview to Side) have no referrer.
    if (!referrer || referrer === 'about:client') {
      return true
    }
    return isCanonicalTargetWithinReferrerDir(targetPath, referrer, resolveRealPath)
  }
  // Block programmatic fetch/XHR reads from file:// pages, matching standard browser behavior.
  if (!request.destination) {
    return false
  }
  if (!referrer) {
    return false
  }
  return isCanonicalTargetWithinReferrerDir(targetPath, referrer, resolveRealPath)
}

function forbiddenFileResponse(): Response {
  return new Response('Forbidden', {
    status: 403,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' }
  })
}

export function installBrowserSessionFileProtocolGuard(sess: Session): void {
  if (
    typeof sess.protocol?.handle !== 'function' ||
    typeof sess.protocol?.isProtocolHandled !== 'function' ||
    sess.protocol.isProtocolHandled('file')
  ) {
    return
  }
  sess.protocol.handle('file', async (request) => {
    if (!(await isAllowedBrowserFileProtocolRequest(request))) {
      return forbiddenFileResponse()
    }
    return net.fetch(request.url, { bypassCustomProtocolHandlers: true })
  })
}

export function removeBrowserSessionFileProtocolGuard(sess: Session): void {
  if (
    typeof sess.protocol?.unhandle !== 'function' ||
    typeof sess.protocol?.isProtocolHandled !== 'function' ||
    !sess.protocol.isProtocolHandled('file')
  ) {
    return
  }
  sess.protocol.unhandle('file')
}
