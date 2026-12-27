import { parseWslUncPath, toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { extractUncShareHost, isSameUncHost } from '../../../shared/file-access/unc-host'
import { escapeLiteralPercent } from '../../../shared/file-links/file-uri-path'
import { hasNulCharacter } from '../../../shared/terminal/output/osc7-path-text'

export type ParsedFileUriPath = {
  path: string
  hostname: string
}

export type ParseFileUriPathOptions = {
  pathFlavor?: 'posix' | 'win32'
  remotePosixAuthority?: boolean
  wslDistro?: string
  uncHost?: string | null
}

export function parseFileUriPath(
  uri: string,
  options: ParseFileUriPathOptions = {}
): string | null {
  return parseFileUriPathParts(uri, options)?.path ?? null
}

const FILE_URI_AUTHORITY = /^file:\/\/[^/]*/i

// oxlint-disable-next-line no-control-regex -- a URL parser strips or trims raw C0 bytes, so they are encoded.
const RAW_C0_OR_SPACE = /[\u0000-\u0020]/g

/**
 * Some shells (nushell) send `#`, `?`, a lone `%`, spaces and control bytes raw in the path. A URL
 * parser would cut the path at `#`/`?`, reject the `%`, and strip or trim the rest, naming another
 * folder. A properly encoded URI from a sender that never sends a query or fragment has none of
 * them there, so its result is unchanged. A raw `%41` stays ambiguous and decodes to `A`.
 */
function encodeRawPathDelimiters(uri: string, preserveBackslashes: boolean): string {
  const authority = FILE_URI_AUTHORITY.exec(uri)
  if (!authority) {
    return uri
  }
  const path = escapeLiteralPercent(uri.slice(authority[0].length))
    .replace(/#/g, '%23')
    .replace(/\?/g, '%3F')
    .replace(
      RAW_C0_OR_SPACE,
      (char) => `%${char.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()}`
    )
  // Why: a POSIX folder name may hold a literal backslash, which the URL parser reads as a separator.
  return authority[0] + (preserveBackslashes ? path.replace(/\\/g, '%5C') : path)
}

export function parseFileUriPathParts(
  uri: string,
  options: ParseFileUriPathOptions = {}
): ParsedFileUriPath | null {
  const pathFlavor = options.pathFlavor ?? (process.platform === 'win32' ? 'win32' : 'posix')
  try {
    const url = new URL(encodeRawPathDelimiters(uri, pathFlavor === 'posix' && !options.wslDistro))
    if (url.protocol !== 'file:') {
      return null
    }

    const decodedPath = decodeURIComponent(url.pathname)
    if (hasNulCharacter(decodedPath)) {
      return null
    }
    const hostname = url.hostname.toLowerCase()
    if (options.wslDistro) {
      return { path: toWindowsWslPath(decodedPath, options.wslDistro), hostname }
    }
    if (pathFlavor !== 'win32') {
      return { path: decodedPath, hostname }
    }

    if (/^\/[A-Za-z]:/.test(decodedPath)) {
      return { path: decodedPath.slice(1), hostname }
    }
    // Windows treats any two leading separators (`//`, `/\`, `\\`) as a UNC share.
    if (/^[\\/]{2}/.test(decodedPath)) {
      const uncCandidate = decodedPath.startsWith('/\\\\') ? decodedPath.slice(1) : decodedPath
      const backslashed = uncCandidate.replace(/\//g, '\\')
      if (/^\\\\[?.]\\/.test(backslashed)) {
        return null
      }
      if (parseWslUncPath(backslashed) !== null) {
        return { path: uncCandidate, hostname }
      }
      const uncHost = extractUncShareHost(backslashed)
      return uncHost && isSameUncHost(uncHost, options.uncHost)
        ? { path: uncCandidate, hostname: uncHost.toLowerCase() }
        : null
    }
    // Local and remote-POSIX authorities keep POSIX paths; nonlocal Windows authorities require WSL or the launch SMB host.
    if (hostname && hostname !== 'localhost' && !options.remotePosixAuthority) {
      const isAllowedUnc =
        parseWslUncPath(`\\\\${url.hostname}\\x`) !== null ||
        isSameUncHost(url.hostname, options.uncHost)
      if (!isAllowedUnc) {
        return null
      }
      return { path: `\\\\${url.hostname}${decodedPath.replace(/\//g, '\\')}`, hostname }
    }
    return { path: decodedPath, hostname }
  } catch {
    return null
  }
}
