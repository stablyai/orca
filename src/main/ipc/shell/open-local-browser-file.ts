import { constants } from 'node:fs'
import { lstat, open, readlink, type FileHandle } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize, parse, resolve, sep } from 'node:path'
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

function splitPathAfterRoot(normalizedPath: string): { root: string; segments: string[] } | null {
  const { root } = parse(normalizedPath)
  if (!root) {
    return null
  }
  const rest = normalizedPath.slice(root.length)
  const segments = rest.split(/[\\/]+/).filter(Boolean)
  return { root, segments }
}

/**
 * Walk every path component with `lstat` + `readlink` without ever following a symlink into a
 * UNC share or device namespace. Returns the symlink-free canonical path and all visited file-level names.
 */
async function resolveLocalPathNoFollow(
  initialPath: string,
  core: Pick<ShellCorePort, 'permitNetworkPaths'>,
  deps: Pick<OpenLocalBrowserFileDeps, 'lstat' | 'readlink'>
): Promise<{ canonicalPath: string; names: string[] } | null> {
  const names: string[] = [initialPath]
  let current = normalize(initialPath)
  let hops = 0

  while (hops <= MAX_SYMLINK_HOPS) {
    if (
      !isAbsolute(current) ||
      isUncOrDevicePath(current) ||
      !(await isPermittedShellNetworkPath(current, core))
    ) {
      return null
    }
    const split = splitPathAfterRoot(current)
    if (!split || split.segments.length === 0) {
      return null
    }

    let prefix = split.root
    let redirected = false

    for (let i = 0; i < split.segments.length; i++) {
      prefix = i === 0 ? `${split.root}${split.segments[i]}` : join(prefix, split.segments[i])
      let entryStats: Awaited<ReturnType<typeof lstat>>
      try {
        entryStats = await deps.lstat(prefix)
      } catch {
        return null
      }

      if (!entryStats.isSymbolicLink()) {
        continue
      }

      hops += 1
      if (hops > MAX_SYMLINK_HOPS) {
        return null
      }

      let rawTarget: string
      try {
        rawTarget = await deps.readlink(prefix)
      } catch {
        return null
      }

      if (!rawTarget || isUncOrDevicePath(rawTarget)) {
        return null
      }

      const resolvedLink = isAbsolute(rawTarget)
        ? normalize(rawTarget)
        : resolve(dirname(prefix), rawTarget)
      if (isUncOrDevicePath(resolvedLink)) {
        return null
      }

      const remaining = split.segments.slice(i + 1)
      current =
        remaining.length > 0
          ? normalize(`${resolvedLink}${sep}${remaining.join(sep)}`)
          : resolvedLink
      if (remaining.length === 0) {
        names.push(current)
      }
      redirected = true
      break
    }

    if (!redirected) {
      if (names.at(-1) !== current) {
        names.push(current)
      }
      return { canonicalPath: current, names }
    }
  }

  return null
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
 * Walks symlinks hop-by-hop (blocking UNC/device hops before any stat/open), inspects the
 * single opened file descriptor, and binds both OS handoff paths to the verified canonical file.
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
  const { canonicalPath, names } = resolved
  if (!hasSafeExternalLocalBrowserFileExtension(canonicalPath)) {
    return false
  }

  const openFlags =
    process.platform !== 'win32' && typeof constants.O_NOFOLLOW === 'number'
      ? constants.O_RDONLY | constants.O_NOFOLLOW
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
