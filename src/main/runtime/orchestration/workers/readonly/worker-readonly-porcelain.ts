export type GitPorcelainEntry = {
  status: string
  statuses?: string[]
  origPath?: string
}

function isRenameOrCopyStatus(status: string): boolean {
  return status[0] === 'R' || status[0] === 'C' || status[1] === 'R' || status[1] === 'C'
}

function unquotePorcelainPath(raw: string): string {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    return raw.slice(1, -1).replace(/\\([\\tnr"])/g, (_match, escaped: string) => {
      switch (escaped) {
        case 't':
          return '\t'
        case 'n':
          return '\n'
        case 'r':
          return '\r'
        default:
          return escaped
      }
    })
  }
  return raw
}

function recordPorcelainEntry(
  entries: Map<string, GitPorcelainEntry>,
  filePath: string,
  status: string,
  origPath?: string
): void {
  const existing = entries.get(filePath)
  if (!existing) {
    entries.set(filePath, origPath ? { status, origPath } : { status })
    return
  }
  const statuses = existing.statuses ? [...existing.statuses, status] : [existing.status, status]
  // Preserve tracked status (e.g. `D ` in `git rm --cached`) ahead of `??` so tracked diffs and deletions stay visible.
  const primaryStatus = isTrackedDirtyPorcelainStatus(existing.status) ? existing.status : status
  entries.set(filePath, {
    status: primaryStatus,
    statuses,
    ...(existing.origPath || origPath ? { origPath: existing.origPath ?? origPath } : {})
  })
}

/**
 * Parse `git status --porcelain=v1 -z -uall` (preferred, NUL-delimited, zero quoting ambiguity)
 * or newline-delimited `--porcelain=v1 -uall` (legacy/fixtures) into relative path -> entry.
 */
export function parseGitPorcelainEntries(porcelain: string): Map<string, GitPorcelainEntry> {
  const entries = new Map<string, GitPorcelainEntry>()
  if (!porcelain) {
    return entries
  }
  if (porcelain.includes('\0')) {
    const tokens = porcelain.split('\0')
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]
      if (!token || token.length < 4) {
        continue
      }
      const status = token.slice(0, 2)
      const filePath = token.slice(3)
      let origPath: string | undefined
      if (isRenameOrCopyStatus(status)) {
        origPath = tokens[i + 1] || undefined
        i += 1
      }
      if (filePath) {
        recordPorcelainEntry(entries, filePath, status, origPath)
      }
    }
    return entries
  }
  for (const line of porcelain.split(/\r?\n/)) {
    if (line.length < 4) {
      continue
    }
    const status = line.slice(0, 2)
    const rawPath = line.slice(3)
    if (isRenameOrCopyStatus(status) && rawPath.includes(' -> ')) {
      const sep = rawPath.lastIndexOf(' -> ')
      const origPath = unquotePorcelainPath(rawPath.slice(0, sep))
      const destPath = unquotePorcelainPath(rawPath.slice(sep + 4))
      if (destPath) {
        recordPorcelainEntry(entries, destPath, status, origPath)
      }
      continue
    }
    const normalized = unquotePorcelainPath(rawPath)
    if (normalized) {
      recordPorcelainEntry(entries, normalized, status)
    }
  }
  return entries
}

/** Parse `git status --porcelain=v1 [-z] -uall` into a map of relative path -> 2-char status code. */
export function parseGitPorcelainV1(porcelain: string): Map<string, string> {
  const entries = new Map<string, string>()
  for (const [filePath, entry] of parseGitPorcelainEntries(porcelain)) {
    entries.set(filePath, entry.status)
  }
  return entries
}

export function setOwnRecordEntry(
  record: Record<string, string>,
  key: string,
  value: string
): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true
  })
}

/**
 * Parse `git diff --cached --raw -z` into a map of destination path -> `<newMode>:<newSha>:<status>`
 * so index-only changes are attributed strictly to the exact staged file(s).
 */
export function parseGitDiffRawStagedHashes(rawOutput: string): Record<string, string> | undefined {
  if (!rawOutput) {
    return undefined
  }
  const hashes: Record<string, string> = {}
  const tokens = rawOutput.split('\0')
  for (let i = 0; i < tokens.length; i += 1) {
    const meta = tokens[i]
    if (!meta || !meta.startsWith(':')) {
      continue
    }
    const parts = meta.slice(1).split(' ')
    if (parts.length < 5) {
      continue
    }
    const newMode = parts[1]
    const newSha = parts[3]
    const status = parts[4]
    const firstPath = tokens[i + 1]
    if (!firstPath) {
      break
    }
    if (status.startsWith('R') || status.startsWith('C')) {
      const destPath = tokens[i + 2]
      i += 2
      if (destPath) {
        setOwnRecordEntry(hashes, destPath, `${newMode}:${newSha}:${status}:${firstPath}`)
      }
    } else {
      i += 1
      setOwnRecordEntry(hashes, firstPath, `${newMode}:${newSha}:${status}`)
    }
  }
  return Object.keys(hashes).length > 0 ? hashes : undefined
}

export function isDeletedPorcelainStatus(status: string): boolean {
  return status[0] === 'D' || status[1] === 'D'
}

export function isTrackedDirtyPorcelainStatus(status: string): boolean {
  return status !== '??' && status !== '!!'
}
