import {
  escapeLiteralPercent,
  filesystemPathHrefToFileUri,
  filesystemPathToFileUri,
  fileUriToFilesystemPath
} from '../../../../../shared/file-links/file-uri-path'
import {
  encodeLocalPathHashes,
  parseLineColumn,
  parseLineHashFragment,
  toSameFolderFileLinkHref
} from '../../../../../shared/file-links/file-link-location'
import {
  isWindowsAbsolutePathLike,
  relativePathInsideRoot
} from '../../../../../shared/file-access/cross-platform-path'

// Share classification across preview, rich-editor and link-bubble activation.

export type MarkdownLinkTarget =
  | { kind: 'anchor' }
  | { kind: 'external'; url: string }
  | {
      kind: 'markdown'
      absolutePath: string
      relativePath: string
      line?: number
      column?: number
      anchor?: string
    }
  | {
      kind: 'file'
      uri: string
      absolutePath: string
      relativePath?: string
      line?: number
      column?: number
      anchor?: string
    }

const MARKDOWN_EXTENSIONS = new Set(['.md', '.mdx', '.markdown'])

export function absolutePathToFileUri(filePath: string): string {
  return toFileUrl(filePath)
}

function toFileUrl(filePath: string): string {
  return filesystemPathToFileUri(filePath)
}

function fileUrlToAbsolutePath(url: URL): string | null {
  return fileUriToFilesystemPath(url)
}

export function isSameMarkdownLinkDocument(linkPath: string, filePath: string): boolean {
  const url = URL.parse(toFileUrl(filePath))
  const sourcePath = url && fileUrlToAbsolutePath(url)
  return (
    sourcePath !== null && foldWindowsDriveLetter(linkPath) === foldWindowsDriveLetter(sourcePath)
  )
}

function foldWindowsDriveLetter(path: string): string {
  return path.replace(/^[a-z](?=:\/)/i, (letter) => letter.toUpperCase())
}

function normalizePathForCompare(p: string): string {
  let np = p.replaceAll('\\', '/')
  while (np.endsWith('/') && np.length > 1) {
    np = np.slice(0, -1)
  }
  return np
}

export function hasMarkdownExtension(p: string): boolean {
  const lastDot = p.lastIndexOf('.')
  if (lastDot === -1) {
    return false
  }
  return MARKDOWN_EXTENSIONS.has(p.slice(lastDot).toLowerCase())
}

function hasEmptyBasename(path: string): boolean {
  return path === '' || path.endsWith('/') || path.endsWith('\\') || /^[A-Za-z]:$/.test(path)
}

function resolveRelativeToSource(rawHref: string, sourceFilePath: string): URL | null {
  try {
    if (isWindowsAbsolutePathLike(rawHref)) {
      // Convert Windows drive paths to file URLs before URL mistakes the drive letter for a scheme.
      return new URL(filesystemPathHrefToFileUri(rawHref))
    }
    return new URL(
      encodeLocalPathHashes(toSameFolderFileLinkHref(rawHref)),
      toFileUrl(sourceFilePath)
    )
  } catch {
    return null
  }
}

function computeRelativePath(absolutePath: string, worktreeRoot: string): string {
  return relativePathInsideRoot(worktreeRoot, absolutePath) ?? normalizePathForCompare(absolutePath)
}

/**
 * GitHub reads `/docs/a.md` from the repository root, while a file URL reads it from the disk root.
 * Returns the href from the workspace root, or null for any other href.
 */
export function repositoryRootHref(
  rawHref: string,
  sourceFilePath: string,
  worktreeRoot: string | null | undefined
): string | null {
  if (!worktreeRoot || !/^\/(?![\\/])/.test(rawHref)) {
    return null
  }
  // `new URL` keeps an encoded slash, so `/docs%2F..%2F..` still holds `..` once decoded.
  const isInWorktree = (path: string | null): boolean =>
    path !== null &&
    !path.split(/[\\/]/).includes('..') &&
    relativePathInsideRoot(worktreeRoot, path) !== null
  const rootHref = `${toFileUrl(worktreeRoot).replace(/\/+$/, '')}${rawHref}`
  // An absolute path into the workspace is already right, and `/../` leaves the repository.
  return isInWorktree(sourceFilePath) &&
    !isInWorktree(fileUrlToAbsolutePath(new URL(rawHref, 'file:///'))) &&
    isInWorktree(fileUrlToAbsolutePath(new URL(rootHref)))
    ? rootHref
    : null
}

export function resolveMarkdownLinkTarget(
  rawHref: string | undefined,
  sourceFilePath: string,
  worktreeRoot: string | null
): MarkdownLinkTarget | null {
  if (rawHref === undefined || rawHref === '') {
    return null
  }
  if (rawHref.startsWith('#')) {
    return { kind: 'anchor' }
  }

  const resolved = resolveRelativeToSource(rawHref, sourceFilePath)
  if (!resolved) {
    return null
  }

  if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
    return { kind: 'external', url: resolved.toString() }
  }

  if (resolved.protocol !== 'file:') {
    return null
  }

  const rawAbsolutePath = fileUrlToAbsolutePath(resolved)
  if (rawAbsolutePath === null) {
    return null
  }

  // Leave non-line fragments such as heading anchors available to normal link handling.
  const hashParsed = parseLineHashFragment(resolved.hash)
  const suffix = /:(\d+)(?::(\d+))?$/.exec(rawAbsolutePath)
  const pathForClassification = suffix ? rawAbsolutePath.slice(0, suffix.index) : rawAbsolutePath
  if (suffix && hasEmptyBasename(pathForClassification)) {
    return null
  }
  // Why: a #L fragment wins, but one without a valid line (#L0) must not hide a :line:col suffix.
  const location = hashParsed?.line != null ? hashParsed : parseLineColumn(suffix?.[1], suffix?.[2])
  const line = location.line ?? undefined
  const column = location.column ?? undefined
  // Why: a heading fragment such as #install; a #L line fragment is already in line/column.
  const anchor = hashParsed || resolved.hash.length < 2 ? undefined : resolved.hash.slice(1)

  if (
    worktreeRoot !== null &&
    hasMarkdownExtension(pathForClassification) &&
    relativePathInsideRoot(worktreeRoot, pathForClassification) !== null
  ) {
    const relativePath = computeRelativePath(pathForClassification, worktreeRoot)
    return {
      kind: 'markdown',
      absolutePath: pathForClassification,
      relativePath,
      line,
      column,
      anchor
    }
  }

  const relativePath =
    worktreeRoot !== null && relativePathInsideRoot(worktreeRoot, pathForClassification) !== null
      ? computeRelativePath(pathForClassification, worktreeRoot)
      : undefined

  // URL keeps a bare % from hrefs like 100%.md; the OS handoff needs it as %25.
  resolved.pathname = escapeLiteralPercent(resolved.pathname)
  // Strip line anchors before OS handoff; trailing-colon syntax requires rebuilding the file URL from its stripped path.
  const cleanUri = hashParsed || suffix ? toFileUrl(pathForClassification) : resolved.toString()
  return {
    kind: 'file',
    uri: cleanUri,
    absolutePath: pathForClassification,
    relativePath,
    line,
    column,
    anchor
  }
}

const HTML_ATTRIBUTE_WHITESPACE = /^[\t\n\f\r ]+|[\t\n\f\r ]+$/g

export function projectMarkdownHrefForClipboard(href: string): string | null {
  const projected = href.replace(HTML_ATTRIBUTE_WHITESPACE, '')
  if (!projected || containsAsciiControl(projected)) {
    return null
  }
  if (
    isWindowsAbsolutePathLike(projected) ||
    projected.startsWith('\\\\') ||
    projected.startsWith('//')
  ) {
    return null
  }
  if (projected.startsWith('#')) {
    return projected
  }

  const scheme = /^([A-Za-z][A-Za-z\d+.-]*):/.exec(projected)?.[1]?.toLowerCase()
  if (!scheme) {
    return projected
  }
  if (scheme !== 'http' && scheme !== 'https' && scheme !== 'file') {
    return null
  }
  try {
    const parsed = new URL(projected)
    if (parsed.protocol !== `${scheme}:`) {
      return null
    }
    if (scheme === 'file' && !parsed.pathname) {
      return null
    }
    return projected
  } catch {
    return null
  }
}

function containsAsciiControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 31 || code === 127) {
      return true
    }
  }
  return false
}
