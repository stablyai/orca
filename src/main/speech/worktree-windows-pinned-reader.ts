import { isAbsolute, relative } from 'node:path'
import { loadWindowsSecurityAsync } from '#shared/secure-storage/windows-security-addon'
import { isSensitiveOrExcludedPath } from '#shared/speech/dictation/dictation-symbol-extractor'
import { isDescendantOrEqualExact } from '../filesystem/local-file-io/filesystem-path-containment'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'

const BINARY_PROBE_BYTES = 8 * 1024
const MAX_WINDOWS_READ_BATCH = 64

type WindowsVerifiedFileEntry = {
  finalPath: string
  data: Uint8Array
}

type WindowsPinnedFileReaderAddon = {
  hasNativeExport: (name: string) => boolean
  readVerifiedRegularFilesAsync: (
    paths: readonly string[],
    maxBytes: number
  ) => Promise<readonly (WindowsVerifiedFileEntry | null)[]>
}

type WindowsPinnedSecurityLoader = () => Promise<
  { addon: WindowsPinnedFileReaderAddon } | { error: string }
>

function stripWindowsNamespacePrefix(value: string): string | null {
  const lower = value.toLowerCase()
  if (lower.startsWith('\\\\?\\unc\\') || lower.startsWith('\\\\.\\unc\\')) {
    return `\\\\${value.slice(8)}`
  }
  if (lower.startsWith('\\\\?\\') || lower.startsWith('\\\\.\\')) {
    const rest = value.slice(4)
    return /^[A-Za-z]:(?:\\|$)/.test(rest) ? rest : null
  }
  return value
}

/**
 * Normalizes a canonical Windows drive or UNC path returned by `GetFinalPathNameByHandleW`
 * (or a canonicalized worktree root), rejecting device/volume-GUID paths, traversal segments,
 * and NTFS alternate data streams.
 */
export function normalizeWindowsCanonicalPath(raw: string): string | null {
  if (!raw || raw.includes('\0')) {
    return null
  }
  const backslashNormalized = raw.replace(/\//g, '\\')
  const stripped = stripWindowsNamespacePrefix(backslashNormalized)
  if (!stripped) {
    return null
  }
  if (/^[A-Za-z]:(?:\\|$)/.test(stripped)) {
    const drive = stripped.slice(0, 2)
    const rest = stripped.slice(2)
    if (rest.includes(':')) {
      return null
    }
    const segments = rest.split('\\').filter(Boolean)
    if (segments.some((segment) => segment === '.' || segment === '..')) {
      return null
    }
    return segments.length === 0 ? `${drive}\\` : `${drive}\\${segments.join('\\')}`
  }
  if (stripped.startsWith('\\\\') && !stripped.startsWith('\\\\\\')) {
    const segments = stripped.slice(2).split('\\').filter(Boolean)
    if (
      segments.length < 2 ||
      segments.some((segment) => segment === '.' || segment === '..' || segment.includes(':'))
    ) {
      return null
    }
    return `\\\\${segments.join('\\')}`
  }
  return null
}

/**
 * Verifies that the handle-bound canonical path returned by Windows lies strictly inside
 * `canonicalRootPath` (never matching sibling prefixes or the root itself) and passes all
 * sensitive-path exclusions. Returns the POSIX-normalized relative path, or `null` on rejection.
 */
export function extractContainedWindowsRelativePath(
  canonicalFinalPath: string,
  canonicalRootPath: string
): string | null {
  if (
    !canonicalFinalPath ||
    !canonicalRootPath ||
    canonicalFinalPath.includes('\0') ||
    canonicalRootPath.includes('\0')
  ) {
    return null
  }
  // Allows POSIX test hosts exercising mocked `process.platform === 'win32'` via fake addon.
  if (canonicalRootPath.startsWith('/')) {
    if (
      !canonicalFinalPath.startsWith('/') ||
      !isDescendantOrEqualExact(canonicalFinalPath, canonicalRootPath)
    ) {
      return null
    }
    const rel = relative(canonicalRootPath, canonicalFinalPath)
    return rel &&
      rel !== '.' &&
      !rel.startsWith('..') &&
      !isAbsolute(rel) &&
      !isSensitiveOrExcludedPath(rel)
      ? rel
      : null
  }
  const normalizedRoot = normalizeWindowsCanonicalPath(canonicalRootPath)
  const normalizedFinal = normalizeWindowsCanonicalPath(canonicalFinalPath)
  if (!normalizedRoot || !normalizedFinal) {
    return null
  }
  const rootLower = normalizedRoot.toLowerCase()
  const finalLower = normalizedFinal.toLowerCase()
  const requiredPrefix = rootLower.endsWith('\\') ? rootLower : `${rootLower}\\`
  if (!finalLower.startsWith(requiredPrefix)) {
    return null
  }
  const relWin = normalizedFinal.slice(requiredPrefix.length)
  const relPosix = relWin.replace(/\\/g, '/')
  if (
    !relPosix ||
    relPosix === '.' ||
    relPosix.startsWith('..') ||
    isSensitiveOrExcludedPath(relPosix)
  ) {
    return null
  }
  return relPosix
}

function decodeBoundedTextBytes(data: Uint8Array, maxBytes: number): string | null {
  if (data.byteLength > maxBytes) {
    return null
  }
  if (data.byteLength === 0) {
    return ''
  }
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  const probeLen = Math.min(bytes.length, BINARY_PROBE_BYTES)
  if (bytes.subarray(0, probeLen).includes(0)) {
    return null
  }
  return bytes.toString('utf8')
}

/**
 * Reads bounded UTF-8 file contents on Windows using `@orca/windows-security`'s handle-bound
 * native reader (`CreateFileW(FILE_FLAG_OPEN_REPARSE_POINT)` + `GetFinalPathNameByHandleW` +
 * `ReadFile` on the same kernel handle). Fails closed (`null`) if the native reader is unavailable
 * or any handle resolves outside `worktreeRootRealPath` or to a sensitive/binary file.
 */
export async function readWindowsRootPinnedBatch(
  worktreeRootRealPath: string,
  targetPaths: readonly string[],
  maxBytes: number,
  options: { signal?: AbortSignal; loadSecurity?: WindowsPinnedSecurityLoader } = {}
): Promise<(string | null)[]> {
  const results: (string | null)[] = targetPaths.map(() => null)
  const boundedMaxBytes = Math.max(0, Math.floor(maxBytes))
  if (targetPaths.length === 0 || options.signal?.aborted) {
    return results
  }
  let security: Awaited<ReturnType<WindowsPinnedSecurityLoader>>
  try {
    security = await (options.loadSecurity ?? loadWindowsSecurityAsync)()
  } catch {
    return results
  }
  if ('error' in security || !security.addon.hasNativeExport('readVerifiedRegularFilesAsync')) {
    return results
  }
  const canonicalRoot = windowsFsPath(worktreeRootRealPath, 'win32')
  const fsPaths = targetPaths.map((filePath) => windowsFsPath(filePath, 'win32'))
  for (let offset = 0; offset < fsPaths.length; offset += MAX_WINDOWS_READ_BATCH) {
    if (options.signal?.aborted) {
      break
    }
    const chunkPaths = fsPaths.slice(offset, offset + MAX_WINDOWS_READ_BATCH)
    let entries: readonly (WindowsVerifiedFileEntry | null)[]
    try {
      entries = await security.addon.readVerifiedRegularFilesAsync(chunkPaths, boundedMaxBytes)
    } catch {
      return results
    }
    if (
      options.signal?.aborted ||
      !Array.isArray(entries) ||
      entries.length !== chunkPaths.length
    ) {
      return results
    }
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]
      if (!entry || typeof entry.finalPath !== 'string' || !(entry.data instanceof Uint8Array)) {
        continue
      }
      if (!extractContainedWindowsRelativePath(entry.finalPath, canonicalRoot)) {
        continue
      }
      results[offset + index] = decodeBoundedTextBytes(entry.data, boundedMaxBytes)
    }
  }
  return results
}
