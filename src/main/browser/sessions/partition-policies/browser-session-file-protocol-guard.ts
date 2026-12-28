import { realpath, stat } from 'node:fs/promises'
import { dirname, extname, isAbsolute, parse, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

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

/** Matches a commit to its request across a fragment, a directory's trailing slash and Windows case. */
export function fileLoadKey(url: string): string {
  const hash = url.indexOf('#')
  const key = (hash === -1 ? url : url.slice(0, hash)).replace(/\/+$/, '')
  return process.platform === 'win32' ? key.toLowerCase() : key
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

/**
 * Folder a user-opened file URL roots its tab at. Decided by stat, not a trailing slash: a
 * slashless directory URL roots at the directory itself, never its parent.
 */
export async function resolveLocalRootForFileUrl(rawUrl: string): Promise<string | null> {
  const filePath = tryFileUrlToPath(rawUrl)
  if (!filePath) {
    return null
  }
  try {
    return (await stat(filePath)).isDirectory() ? filePath : dirname(filePath)
  } catch {
    return folderOf(filePath)
  }
}

/** Canonical file URL (keeping search and hash) when it stays inside folder; escaping symlinks fail. */
export async function resolveFileUrlInsideFolder(
  folder: string,
  rawUrl: string
): Promise<string | null> {
  const targetPath = tryFileUrlToPath(rawUrl)
  if (!targetPath || !isOnSameVolume(folder, targetPath)) {
    return null
  }
  try {
    const [canonicalFolder, canonicalTarget] = await Promise.all([
      realpath(folder),
      realpath(targetPath)
    ])
    if (!isInsideDirectory(canonicalFolder, canonicalTarget)) {
      return null
    }
    const canonicalUrl = pathToFileURL(canonicalTarget)
    const original = new URL(rawUrl)
    canonicalUrl.search = original.search
    canonicalUrl.hash = original.hash
    return canonicalUrl.href
  } catch {
    return null
  }
}

// Checked before realpath: resolving a UNC path on another host opens an SMB connection.
function isOnSameVolume(folder: string, targetPath: string): boolean {
  const fold = (root: string): string => (process.platform === 'win32' ? root.toLowerCase() : root)
  return fold(parse(folder).root) === fold(parse(targetPath).root)
}

const MEDIA_AND_IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.ico',
  '.bmp',
  '.svg',
  '.mp4',
  '.webm',
  '.ogg',
  '.mp3',
  '.wav',
  '.flac',
  '.m4a',
  '.aac',
  '.opus'
])
const FRAME_EXTENSIONS = new Set(['.html', '.htm', '.xhtml', '.pdf', ...MEDIA_AND_IMAGE_EXTENSIONS])
const SCRIPT_EXTENSIONS = new Set(['.js', '.mjs', '.cjs'])
const STYLESHEET_EXTENSIONS = new Set(['.css'])
const FONT_EXTENSIONS = new Set(['.woff', '.woff2', '.ttf', '.otf', '.eot'])
const OTHER_EXTENSIONS = new Set([
  ...SCRIPT_EXTENSIONS,
  ...STYLESHEET_EXTENSIONS,
  ...MEDIA_AND_IMAGE_EXTENSIONS,
  ...FONT_EXTENSIONS,
  '.wasm',
  '.map',
  '.webmanifest',
  '.vtt'
])

function hasRelativeDotSegment(directoryPath: string, targetPath: string): boolean {
  const rel = relative(directoryPath, targetPath)
  if (!rel) {
    return false
  }
  return rel.split(sep).some((segment) => segment.startsWith('.'))
}

function isAllowedSubresourceExtension(
  resourceType: string | undefined,
  filePath: string
): boolean {
  if (!resourceType) {
    return false
  }
  const ext = extname(filePath).toLowerCase()
  switch (resourceType) {
    case 'subFrame':
    case 'object':
      return FRAME_EXTENSIONS.has(ext)
    case 'script':
      return SCRIPT_EXTENSIONS.has(ext)
    case 'stylesheet':
      return STYLESHEET_EXTENSIONS.has(ext)
    case 'image':
    case 'font':
    case 'media':
      return true
    case 'other':
      return OTHER_EXTENSIONS.has(ext)
    default:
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
  if (request.resourceType === 'mainFrame') {
    // Decided by who started it, not the URL the tab still shows while the load starts.
    if (request.initiatorOrigin === undefined) {
      return true
    }
    // Otherwise only a file page may move its top frame, within the tab's local root.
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
  // Report assets may sit anywhere in the root; a symlinked page's own folder can't widen it.
  const folder = request.localRoot ?? folderOf(pagePath)
  if (!isOnSameVolume(folder, targetPath)) {
    return false
  }
  try {
    const [canonicalTarget, canonicalFolder] = await Promise.all([
      resolveRealPath(targetPath),
      resolveRealPath(folder)
    ])
    if (!isInsideDirectory(canonicalFolder, canonicalTarget)) {
      return false
    }
    if (request.resourceType === 'mainFrame') {
      return true
    }
    if (
      hasRelativeDotSegment(folder, targetPath) ||
      hasRelativeDotSegment(canonicalFolder, canonicalTarget)
    ) {
      return false
    }
    return (
      isAllowedSubresourceExtension(request.resourceType, targetPath) &&
      isAllowedSubresourceExtension(request.resourceType, canonicalTarget)
    )
  } catch {
    return false
  }
}
