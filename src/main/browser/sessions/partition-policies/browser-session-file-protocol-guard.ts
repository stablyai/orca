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
  /** Folder of the file the user or Orca last opened in this tab; file pages may move within it. */
  localRoot?: string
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

function folderOf(filePath: string): string {
  // A directory listing is its own folder, not its parent.
  return filePath.endsWith(sep) ? filePath : dirname(filePath)
}

/** The folder a file URL's page lives in, or null for non-file URLs. */
export function fileUrlFolder(rawUrl: string): string | null {
  const filePath = tryFileUrlToPath(rawUrl)
  return filePath ? folderOf(filePath) : null
}

/** Path-only containment for synchronous navigation handlers; symlinks need isFileUrlInsideFolder. */
export function isFileUrlInsideFolderByPath(folder: string, rawUrl: string): boolean {
  const targetPath = tryFileUrlToPath(rawUrl)
  return targetPath !== null && isInsideDirectory(folder, targetPath)
}

/** Canonical containment: escaping symlinks and missing files fail. */
export async function isFileUrlInsideFolder(folder: string, rawUrl: string): Promise<boolean> {
  const targetPath = tryFileUrlToPath(rawUrl)
  if (!targetPath) {
    return false
  }
  try {
    const [canonicalFolder, canonicalTarget] = await Promise.all([
      realpath(folder),
      realpath(targetPath)
    ])
    return isInsideDirectory(canonicalFolder, canonicalTarget)
  } catch {
    return false
  }
}

// The folder itself counts as inside: a directory listing never leaves it.
function isInsideDirectory(directoryPath: string, targetPath: string): boolean {
  const rel = relative(directoryPath, targetPath)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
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
  const pagePath = tryFileUrlToPath(request.pageUrl?.trim() ?? '')
  let folders: string[]
  if (request.resourceType === 'mainFrame') {
    // Decided by who started it, not the URL the tab still shows while the load starts.
    if (request.initiatorOrigin === undefined) {
      return true
    }
    // A file page may move its top frame only within the tab's local root (or its own folder).
    if (request.initiatorOrigin !== 'file://' || !pagePath) {
      return false
    }
    folders = [request.localRoot ?? folderOf(pagePath)]
  } else if (request.resourceType === 'xhr' || !pagePath) {
    // Block programmatic fetch/XHR reads on file://, matching standard Chromium/Firefox/Safari behavior.
    return false
  } else {
    // Also inside the root: a symlinked page's lexical folder can sit outside it.
    folders = request.localRoot ? [folderOf(pagePath), request.localRoot] : [folderOf(pagePath)]
  }
  try {
    const [canonicalTarget, ...canonicalFolders] = await Promise.all(
      [targetPath, ...folders].map((path) => resolveRealPath(path))
    )
    return canonicalFolders.every((folder) => isInsideDirectory(folder, canonicalTarget))
  } catch {
    return false
  }
}
