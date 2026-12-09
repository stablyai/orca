import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  parseTomlSingleLineStringValue,
  updateTomlLineScanState
} from './config-toml-line-scan'

// An account home's databases live with the shared history store; the line is Orca's, per home.
export const CODEX_SHARED_SQLITE_HOME_MARKER = '# orca: Codex history shared across accounts'
const SAVED_SQLITE_HOME = '# orca: saved sqlite_home '

/** Remove Orca's line so it never reaches the user's own ~/.codex config. */
export function stripCodexSharedSqliteHome(config: string): string {
  if (!config.includes(CODEX_SHARED_SQLITE_HOME_MARKER)) {
    return config
  }
  let scan = createTomlLineScanState()
  const kept: string[] = []
  for (const line of config.split('\n')) {
    const structural = isTomlStructuralLine(scan)
    scan = updateTomlLineScanState(scan, line)
    if (structural && line.startsWith(SAVED_SQLITE_HOME)) {
      kept.push(line.slice(SAVED_SQLITE_HOME.length))
    } else if (!structural || !line.trimEnd().endsWith(CODEX_SHARED_SQLITE_HOME_MARKER)) {
      kept.push(line)
    }
  }
  return kept.join('\n')
}

/** The store path in Orca's own line, or null when the config has none. */
export function readCodexSharedSqliteHome(config: string): string | null {
  const line = findTopLevelSqliteHomeLine(config)?.line
  if (line) {
    const match = /^sqlite_home = (".*") # orca: /.exec(line.trimEnd())
    if (match && line.trimEnd().endsWith(CODEX_SHARED_SQLITE_HOME_MARKER)) {
      try {
        const value: unknown = JSON.parse(match[1])
        return typeof value === 'string' ? value : null
      } catch {
        return null
      }
    }
  }
  return null
}

function isTopLevelSqliteHomeLine(line: string): boolean {
  if (/^\s*sqlite_home\s*=/.test(line)) {
    return true
  }
  const key = parseTomlSingleLineStringValue(line, 0)
  return key?.value === 'sqlite_home' && /^\s*=/.test(line.slice(key.end))
}

/** The top-level sqlite_home line (the user's or Orca's), or null when the config has none. */
function findTopLevelSqliteHomeLine(
  config: string
): { line: string; index: number; count: number } | null {
  let scan = createTomlLineScanState()
  const lines = config.split('\n')
  for (const [index, line] of lines.entries()) {
    const structural = isTomlStructuralLine(scan)
    scan = updateTomlLineScanState(scan, line)
    if (!structural) {
      continue
    }
    if (getTomlTableHeader(line)) {
      return null
    }
    if (isTopLevelSqliteHomeLine(line)) {
      let end = index + 1
      while (end < lines.length && !isTomlStructuralLine(scan)) {
        scan = updateTomlLineScanState(scan, lines[end])
        end += 1
      }
      return { line, index, count: end - index }
    }
  }
  return null
}

/** True when top-level config sets `sqlite_home` (even if multiline or unparsable). */
export function hasCodexSqliteHomeConfig(config: string): boolean {
  return findTopLevelSqliteHomeLine(config) !== null
}

/** Where a home's config puts Codex's databases, from a single-line string value. */
export function readCodexConfiguredSqliteHome(config: string): string | null {
  const line = findTopLevelSqliteHomeLine(config)?.line
  if (!line) {
    return null
  }
  const key = parseTomlSingleLineStringValue(line, 0)
  const eq = line.indexOf('=', key ? key.end : 0)
  return (eq !== -1 && parseTomlSingleLineStringValue(line, eq + 1)?.value) || null
}

/** Applies the shared location and saves any SQLite setting shadowed by isolation. */
export function applyCodexSharedSqliteHome(
  config: string,
  sqliteHome: string | null,
  force = false
): string {
  let stripped = stripCodexSharedSqliteHome(config)
  if (sqliteHome === null) {
    return stripped
  }
  const existingLine = findTopLevelSqliteHomeLine(stripped)
  if (existingLine && !force) {
    return stripped
  }
  if (existingLine) {
    const lines = stripped.split('\n')
    for (let offset = 0; offset < existingLine.count; offset += 1) {
      const index = existingLine.index + offset
      lines[index] = SAVED_SQLITE_HOME + lines[index]
    }
    stripped = lines.join('\n')
  }
  const newline = stripped.includes('\r\n') ? '\r\n' : '\n'
  // Top-level keys must precede every table.
  return `sqlite_home = ${JSON.stringify(sqliteHome)} ${CODEX_SHARED_SQLITE_HOME_MARKER}${newline}${stripped}`
}
