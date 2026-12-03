import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export type BrowserFileWebRequest = {
  url: string
  resourceType?: string
  pageUrl?: string
  /**
   * Unset for loads Orca or the user started, including across their redirects; a page-started
   * load keeps the page's origin across redirects.
   */
  initiatorOrigin?: string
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
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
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
  if (request.resourceType === 'mainFrame') {
    // Decided by who started it, not the URL the tab still shows while the load starts.
    if (request.initiatorOrigin === undefined) {
      return true
    }
    // A file page may move its top frame only within its own folder, like its subresources.
    if (request.initiatorOrigin !== 'file://') {
      return false
    }
  } else if (request.resourceType === 'xhr') {
    // Block programmatic fetch/XHR reads on file://, matching standard Chromium/Firefox/Safari behavior.
    return false
  }
  const pagePath = tryFileUrlToPath(request.pageUrl?.trim() ?? '')
  if (!pagePath) {
    return false
  }
  try {
    const [canonicalTarget, canonicalPageDir] = await Promise.all([
      resolveRealPath(targetPath),
      // A directory listing's own folder, not its parent.
      resolveRealPath(pagePath.endsWith(sep) ? pagePath : dirname(pagePath))
    ])
    return isInsideDirectory(canonicalPageDir, canonicalTarget)
  } catch {
    return false
  }
}
