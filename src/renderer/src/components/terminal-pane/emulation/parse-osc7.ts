// xterm strips OSC 7 framing; the payload is a file:// URI reporting the shell’s current directory.
import { escapeLiteralPercent } from '../../../../../shared/file-links/file-uri-path'
import { extractUncShareHost, isSameUncHost } from '../../../../../shared/file-access/unc-host'
import { parseWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { hasNulCharacter } from '../../../../../shared/terminal/output/osc7-path-text'

// [\s\S]: a raw newline in a folder name is part of the path (nushell sends it unencoded).
const OSC7_URI = /^file:\/\/([^/]*)(\/[\s\S]*)$/

type ParseOsc7Options = {
  uncHost?: string | null
}

/**
 * Parse an OSC 7 payload and return the decoded path, or null if the payload
 * is not a file URI we recognize. Returns the path a `cwd` option of
 * `child_process.spawn` / `node-pty` would accept on the current platform.
 */
export function parseOsc7(data: string, options: ParseOsc7Options = {}): string | null {
  const match = OSC7_URI.exec(data)
  if (!match) {
    return null
  }
  const host = match[1]
  let path: string
  try {
    path = decodeURIComponent(escapeLiteralPercent(match[2]))
  } catch {
    return null
  }
  if (!path || hasNulCharacter(path)) {
    return null
  }
  // Windows treats any two leading separators (`//`, `/\`, `\\`) as a UNC share.
  if (/^[\\/]{2}/.test(path)) {
    const uncCandidate = path.startsWith('/\\\\') ? path.slice(1) : path
    const backslashed = uncCandidate.replace(/\//g, '\\')
    if (/^\\\\[?.]\\/.test(backslashed)) {
      return null
    }
    // Reject four-slash or encoded-backslash UNC URIs unless WSL or the launch SMB host.
    if (parseWslUncPath(backslashed) !== null) {
      return uncCandidate
    }
    const uncHost = extractUncShareHost(backslashed)
    return uncHost && isSameUncHost(uncHost, options.uncHost) ? uncCandidate : null
  }
  const isWindowsDrivePath = /^\/[A-Za-z]:/.test(path)
  if (options.uncHost && !isWindowsDrivePath) {
    // Only the launch UNC server is a known Windows file host; other hosts may name POSIX shells.
    if (host.toLowerCase() === options.uncHost.toLowerCase()) {
      return `\\\\${host}${path.replace(/\//g, '\\')}`
    }
  }
  // Strip the URI’s leading slash from drive paths; sandboxed renderers lack process.platform, so detect Windows paths by shape.
  if (isWindowsDrivePath) {
    path = path.slice(1)
  }
  return path
}
