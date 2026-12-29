import { posix, win32 } from 'node:path'
import {
  foldWslUncPathCaseInsensitiveParts,
  toWindowsWslNameChars
} from '#shared/file-access/wsl-paths'

export function looksLikeWindowsPath(pathValue: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(pathValue) || pathValue.startsWith('\\\\')
}

/** Key for grouping by location: slash/case differences must not fragment one folder into many. */
export function normalizeComparablePath(pathValue: string, platform = process.platform): string {
  const wsl = foldWslUncPathCaseInsensitiveParts(pathValue)
  if (wsl) {
    // Claude compares these keys again. Keep a literal Linux backslash encoded across both passes.
    return toWindowsWslNameChars(wsl)
  }
  // Backslash is a file-name character on POSIX, so only Windows paths fold separators.
  if (platform !== 'win32' && !looksLikeWindowsPath(pathValue)) {
    // macOS treats composed and decomposed spellings as one folder; Linux keeps them distinct.
    return platform === 'darwin' ? pathValue.normalize('NFC') : pathValue
  }
  return pathValue.replace(/\\/g, '/').toLowerCase()
}

/** Last two path segments for a cwd no worktree owns; a POSIX name keeps its literal backslash. */
export function defaultUsageProjectLabel(cwd: string | null): string {
  if (!cwd) {
    return 'Unknown location'
  }
  const normalized = looksLikeWindowsPath(cwd) ? cwd.replace(/\\/g, '/') : cwd
  const parts = normalized.split('/').filter(Boolean)
  return parts.length >= 2 ? parts.slice(-2).join('/') : (parts.at(-1) ?? cwd)
}

export function normalizeFsPath(pathValue: string, platform = process.platform): string {
  if (platform === 'win32' || looksLikeWindowsPath(pathValue)) {
    return win32.normalize(win32.resolve(pathValue))
  }
  return posix.normalize(posix.resolve(pathValue))
}
