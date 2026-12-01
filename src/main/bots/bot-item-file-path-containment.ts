// Cross-platform path normalization and ancestor-set containment for bot-item file holds.
import { posix as posixPath } from 'node:path'

const WSL_UNC_PREFIX_RE = /^\/\/wsl(?:\$|\.localhost)\/([^/]+)(\/.*)?$/i

/** Normalizes a filesystem path for cross-platform containment checks (POSIX, macOS, Windows, UNC/WSL). */
export function normalizePathForContainment(
  rawPath: string,
  platform: NodeJS.Platform = process.platform
): string {
  const unified = rawPath.trim().replaceAll('\\', '/')
  if (!unified) {
    return ''
  }
  const wslMatch = WSL_UNC_PREFIX_RE.exec(unified)
  if (wslMatch) {
    const distro = wslMatch[1]!.toLowerCase()
    const sub = posixPath.normalize(wslMatch[2] || '/').replace(/\/$/, '')
    return `//wsl/${distro}${sub === '/' ? '' : sub}`.toLowerCase()
  }
  const uncMatch = /^(\/\/[^/]+\/[^/]+)(\/.*)?$/.exec(unified)
  if (uncMatch) {
    const share = uncMatch[1]!
    const sub = posixPath.normalize(uncMatch[2] || '/').replace(/\/$/, '')
    return `${share}${sub === '/' ? '' : sub}`.toLowerCase()
  }
  const driveMatch = /^([a-zA-Z]:)(\/.*)?$/.exec(unified)
  if (driveMatch) {
    const drive = driveMatch[1]!.toLowerCase()
    const sub = posixPath.normalize(driveMatch[2] || '/').replace(/\/$/, '')
    return `${drive}${sub === '/' ? '' : sub}`.toLowerCase()
  }
  const normalized = posixPath.normalize(unified).replace(/\/$/, '')
  return platform === 'darwin' ? normalized.toLowerCase() : normalized
}

/** Builds an O(1)-lookup set containing every active file link and each of its ancestor directories. */
export function buildHeldFileAncestorKeySet(
  filePaths: readonly string[],
  platform: NodeJS.Platform = process.platform
): ReadonlySet<string> {
  const keys = new Set<string>()
  for (const rawFile of filePaths) {
    let current = normalizePathForContainment(rawFile, platform)
    if (!current) {
      continue
    }
    for (let depth = 0; depth < 64 && current.length > 0; depth++) {
      if (keys.has(current)) {
        break
      }
      keys.add(current)
      const slash = current.lastIndexOf('/')
      if (slash <= 0) {
        break
      }
      current = current.slice(0, slash)
    }
  }
  return keys
}
