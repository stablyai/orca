const SAFE_REMOTE_URL_SCHEMES = new Set(['http:', 'https:', 'ssh:', 'git:'])

function parseGitConfigStringValue(rawValue: string): string | null {
  let inDoubleQuote = false
  let escaped = false
  let out = ''
  let lastSignificantLength = 0

  for (let i = 0; i < rawValue.length; i++) {
    const char = rawValue[i]
    if (escaped) {
      escaped = false
      switch (char) {
        case '"':
        case '\\':
          out += char
          break
        case 't':
          out += '\t'
          break
        case 'n':
          out += '\n'
          break
        case 'b':
          out += '\b'
          break
        default:
          return null
      }
      lastSignificantLength = out.length
      continue
    }
    if (char === '\\') {
      escaped = true
      continue
    }
    if (char === '"') {
      inDoubleQuote = !inDoubleQuote
      // Closing a double quote pins any whitespace that was inside the quoted span.
      lastSignificantLength = out.length
      continue
    }
    if (!inDoubleQuote && (char === '#' || char === ';')) {
      break
    }
    if (!inDoubleQuote && (char === ' ' || char === '\t' || char === '\r')) {
      if (out.length === 0) {
        continue
      }
      out += char
      continue
    }
    out += char
    lastSignificantLength = out.length
  }

  if (inDoubleQuote || escaped) {
    return null
  }
  const value = out.slice(0, lastSignificantLength)
  return value.length > 0 ? value : null
}

export function parseOriginUrlFromGitConfig(config: string): string | null {
  let inOriginRemote = false
  for (const line of config.split(/\r?\n/)) {
    const section = line.match(/^\s*\[([^\]]+)\]/)
    if (section) {
      const header = section[1].trim()
      // Why: Git remote names are case-sensitive even though the section keyword is not.
      const remoteSection = header.match(/^remote\s+"(.+)"$/i)
      inOriginRemote = remoteSection !== null && remoteSection[1] === 'origin'
      continue
    }
    if (!inOriginRemote) {
      continue
    }
    const urlMatch = line.match(/^\s*url\s*=\s*(.*)$/i)
    if (urlMatch) {
      return parseGitConfigStringValue(urlMatch[1])
    }
  }
  return null
}

/** Strip embedded credentials from remote URLs before returning discovery metadata across host boundaries. */
export function sanitizeGitRemoteUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return null
  }
  if (trimmed.includes('://')) {
    try {
      const parsed = new URL(trimmed)
      if (!SAFE_REMOTE_URL_SCHEMES.has(parsed.protocol)) {
        return null
      }
      parsed.password = ''
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        parsed.username = ''
      }
      // Why: query and fragment can smuggle tokens, and Git remotes never need them.
      parsed.search = ''
      parsed.hash = ''
      return parsed.toString()
    } catch {
      return null
    }
  }
  // SCP-style remote (`git@host:org/repo.git`) carries no password slot; reject malformed values.
  if (/^([^@\s:]+@)?([^:\s]+):(.+)$/.test(trimmed)) {
    // Why: an SCP path has no query/fragment slot; `?`/`#` would smuggle secrets past the strip.
    if (trimmed.includes('?') || trimmed.includes('#')) {
      return null
    }
    return trimmed
  }
  return null
}
