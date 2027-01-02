import { constants } from 'node:fs'
import { lstat, open, readlink, type FileHandle } from 'node:fs/promises'
import { isAbsolute, join, parse } from 'node:path'
import { pathToFileURL } from 'node:url'
import { shell } from 'electron'
import {
  hasSafeExternalLocalBrowserFileExtension,
  normalizeExternalLocalBrowserFileUrl
} from '#shared/shell/opening/local-browser-file-url'
import { openPathWithSystemDefault } from '../../system-default-open-path'
import {
  isDeviceNamespacePath,
  isNetworkSharePath
} from '../../filesystem/access/automatic-load-path-text'
import {
  classifyLinkedFile,
  hasShebang,
  isArchiveContent,
  isNativeExecutable
} from './launchable-file-type'
import { isPermittedShellNetworkPath, type ShellCorePort } from './shell-core-port'
import { localFileUriPath } from './shell-owned-path-target'

const CONTENT_INSPECTION_BYTES = 4096
const MAX_SYMLINK_HOPS = 32

export type OpenLocalBrowserFileDeps = {
  openExternal: (url: string) => Promise<void>
  openPath: (targetPath: string) => Promise<string>
  lstat: typeof lstat
  readlink: typeof readlink
  openFile: (targetPath: string, flags: number) => Promise<FileHandle>
}

const DEFAULT_DEPS: OpenLocalBrowserFileDeps = {
  openExternal: (url) => shell.openExternal(url),
  openPath: (targetPath) => openPathWithSystemDefault(targetPath),
  lstat,
  readlink,
  openFile: (targetPath, flags) => open(targetPath, flags)
}

/** Reject any UNC share (`\\host\share`), Windows device namespace (`\\?\`, `\\.\`), or double-slash network path on every platform. */
function isUncOrDevicePath(pathValue: string): boolean {
  if (isDeviceNamespacePath(pathValue) || isNetworkSharePath(pathValue)) {
    return true
  }
  const backslashed = pathValue.replaceAll('/', '\\')
  return backslashed.startsWith('\\\\')
}

function splitRawPath(rawPath: string): { root: string; segments: string[] } {
  const { root } = parse(rawPath)
  const rest = root ? rawPath.slice(root.length) : rawPath
  const segments = rest.split(/[\\/]+/).filter(Boolean)
  return { root, segments }
}

function buildResolvedPath(root: string, segments: readonly string[]): string {
  return segments.length === 0 ? root : join(root, ...segments)
}

/**
 * Walk every path segment with a queue using `lstat` + `readlink` so symlinks are expanded
 * before any following `..` (matching POSIX path resolution) and UNC/device hops are blocked
 * before any stat or open touches them.
 */
async function resolveLocalPathNoFollow(
  initialPath: string,
  core: Pick<ShellCorePort, 'permitNetworkPaths'>,
  deps: Pick<OpenLocalBrowserFileDeps, 'lstat' | 'readlink'>
): Promise<{
  canonicalPath: string
  names: string[]
  finalStats: Awaited<ReturnType<typeof lstat>>
} | null> {
  if (
    !isAbsolute(initialPath) ||
    isUncOrDevicePath(initialPath) ||
    !(await isPermittedShellNetworkPath(initialPath, core))
  ) {
    return null
  }
  const initial = splitRawPath(initialPath)
  if (!initial.root || initial.segments.length === 0) {
    return null
  }

  let root = initial.root
  const resolvedSegments: string[] = []
  const queue: string[] = [...initial.segments]
  const names: string[] = [initialPath]
  let hops = 0
  let finalStats: Awaited<ReturnType<typeof lstat>> | null = null

  while (queue.length > 0) {
    const segment = queue.shift()
    if (!segment || segment === '.') {
      continue
    }
    if (segment === '..') {
      if (resolvedSegments.length > 0) {
        resolvedSegments.pop()
      }
      finalStats = null
      continue
    }

    const candidate = buildResolvedPath(root, [...resolvedSegments, segment])
    if (isUncOrDevicePath(candidate) || !(await isPermittedShellNetworkPath(candidate, core))) {
      return null
    }

    let entryStats: Awaited<ReturnType<typeof lstat>>
    try {
      entryStats = await deps.lstat(candidate)
    } catch {
      return null
    }

    if (!entryStats.isSymbolicLink()) {
      resolvedSegments.push(segment)
      finalStats = entryStats
      continue
    }

    hops += 1
    if (hops > MAX_SYMLINK_HOPS) {
      return null
    }

    let rawTarget: string
    try {
      rawTarget = await deps.readlink(candidate)
    } catch {
      return null
    }

    if (!rawTarget || isUncOrDevicePath(rawTarget)) {
      return null
    }

    const targetSplit = splitRawPath(rawTarget)
    if (isAbsolute(rawTarget)) {
      if (
        !targetSplit.root ||
        isUncOrDevicePath(targetSplit.root) ||
        !(await isPermittedShellNetworkPath(rawTarget, core))
      ) {
        return null
      }
      if (queue.length === 0) {
        names.push(rawTarget)
      }
      // A lone separator root has no drive; keep the link's volume (POSIX root is always "/").
      if (targetSplit.root.length > 1) {
        root = targetSplit.root
      }
      resolvedSegments.length = 0
      queue.unshift(...targetSplit.segments)
    } else {
      if (queue.length === 0) {
        names.push(rawTarget)
      }
      queue.unshift(...targetSplit.segments)
    }
    finalStats = null
  }

  if (resolvedSegments.length === 0 || !finalStats) {
    return null
  }

  const canonicalPath = buildResolvedPath(root, resolvedSegments)
  if (
    isUncOrDevicePath(canonicalPath) ||
    !(await isPermittedShellNetworkPath(canonicalPath, core))
  ) {
    return null
  }
  if (names.at(-1) !== canonicalPath) {
    names.push(canonicalPath)
  }
  return { canonicalPath, names, finalStats }
}

async function matchesOpenedFileIdentity(
  canonicalPath: string,
  expected: { dev: number; ino: number },
  lstatFn: typeof lstat
): Promise<boolean> {
  try {
    const current = await lstatFn(canonicalPath)
    return (
      !current.isSymbolicLink() &&
      current.isFile() &&
      current.dev === expected.dev &&
      current.ino === expected.ino
    )
  } catch {
    return false
  }
}

/**
 * Open a local web-document `file:` URL in the system default browser.
 * Walks symlinks hop-by-hop (blocking UNC/device hops before any stat/open), rejects
 * non-regular files (e.g. FIFOs) before open, inspects the single opened file descriptor,
 * and binds both OS handoff paths to the verified canonical file.
 */
export async function openLocalBrowserFile(
  core: Pick<ShellCorePort, 'permitNetworkPaths'>,
  rawUrl: string,
  overrides: Partial<OpenLocalBrowserFileDeps> = {}
): Promise<boolean> {
  const deps: OpenLocalBrowserFileDeps = { ...DEFAULT_DEPS, ...overrides }
  const safeUrl = normalizeExternalLocalBrowserFileUrl(rawUrl)
  if (!safeUrl) {
    return false
  }
  const filePath = localFileUriPath(safeUrl)
  if (!filePath) {
    return false
  }

  const resolved = await resolveLocalPathNoFollow(filePath, core, deps)
  if (!resolved) {
    return false
  }
  const { canonicalPath, names, finalStats } = resolved
  if (!finalStats.isFile() || finalStats.isDirectory()) {
    return false
  }
  if (!hasSafeExternalLocalBrowserFileExtension(canonicalPath)) {
    return false
  }

  const openFlags =
    process.platform !== 'win32'
      ? constants.O_RDONLY |
        (typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0) |
        (typeof constants.O_NONBLOCK === 'number' ? constants.O_NONBLOCK : 0)
      : constants.O_RDONLY

  let handle: FileHandle
  try {
    handle = await deps.openFile(canonicalPath, openFlags)
  } catch {
    return false
  }

  try {
    const fdStats = await handle.stat()
    if (!fdStats.isFile() || fdStats.isDirectory()) {
      return false
    }
    if (!(await matchesOpenedFileIdentity(canonicalPath, fdStats, deps.lstat))) {
      return false
    }

    const buffer = new Uint8Array(CONTENT_INSPECTION_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, CONTENT_INSPECTION_BYTES, 0)
    const head = buffer.subarray(0, bytesRead)

    if (
      classifyLinkedFile({
        names,
        isFile: fdStats.isFile(),
        isDirectory: fdStats.isDirectory(),
        mode: fdStats.mode,
        head
      }) !== 'open'
    ) {
      return false
    }
    if (isNativeExecutable(head) || isArchiveContent(head) || hasShebang(head)) {
      return false
    }

    const parsedOriginal = new URL(safeUrl)
    const canonicalUrl = pathToFileURL(canonicalPath)
    canonicalUrl.search = parsedOriginal.search
    canonicalUrl.hash = parsedOriginal.hash
    const canonicalFileUrl = canonicalUrl.toString()

    if (!(await matchesOpenedFileIdentity(canonicalPath, fdStats, deps.lstat))) {
      return false
    }

    try {
      // Prefer openExternal(canonicalFileUrl) so ?query and #hash survive into the default browser.
      await deps.openExternal(canonicalFileUrl)
      return true
    } catch {
      // Re-verify file identity before falling back to openPath so a concurrent swap cannot open another file.
      if (!(await matchesOpenedFileIdentity(canonicalPath, fdStats, deps.lstat))) {
        return false
      }
      try {
        const errorMessage = await deps.openPath(canonicalPath)
        return errorMessage.length === 0
      } catch {
        return false
      }
    }
  } finally {
    await handle.close()
  }
}
