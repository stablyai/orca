import {
  parseTomlKeyPath,
  parseTomlTableHeaderPath
} from '../../codex/configuration/toml/config-toml-key-path'
import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  updateTomlLineScanState
} from '../../codex/configuration/toml/config-toml-line-scan'

const isBlank = (line: string): boolean => line.trim() === ''
const isComment = (line: string): boolean => line.trim().startsWith('#')
const isCommentOrBlank = (line: string): boolean => isBlank(line) || isComment(line)

/**
 * Removes the `<root>.<name>` servers' tables, dotted keys and inline entries as a text splice, so
 * every other byte (comments, order, CRLF) stays. Comments after a removed table stay, even at the
 * end of the file, except a run directly above the next table (no blank line between) when both it
 * and the table before it are removed.
 * Null when a server lives inside an inline `<root> = { … }` table, which no line splice can edit.
 */
export function removeTomlMcpServers(
  text: string,
  root: string,
  names: ReadonlySet<string>
): string | null {
  // Each line keeps its terminator, so joining the kept lines restores the bytes exactly.
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const bare = lines.map((line) => line.replace(/\r?\n$/, ''))
  const removed: boolean[] = lines.map(() => false)
  // Comments and blanks outside multiline values; only these can be handed back.
  const restorable: boolean[] = lines.map(() => false)
  let table: string[] | null = []
  let tableRemoved = false
  let state = createTomlLineScanState()
  for (let index = 0; index < lines.length; index++) {
    const line = bare[index]!
    if (!isTomlStructuralLine(state)) {
      removed[index] = tableRemoved
      state = updateTomlLineScanState(state, line)
      continue
    }
    restorable[index] = isCommentOrBlank(line)
    const header = getTomlTableHeader(line)
    if (header) {
      table = parseTomlTableHeaderPath(header)?.segments ?? null
      const nextTableRemoved = table?.[0] === root && names.has(table[1] ?? '')
      if (tableRemoved) {
        const last = nextTableRemoved ? lineAboveAttachedComments(bare, index) : index - 1
        keepTrailingComments(last, removed, restorable)
      }
      tableRemoved = nextTableRemoved
    }
    if (header || tableRemoved) {
      removed[index] = tableRemoved
      state = updateTomlLineScanState(state, line)
      continue
    }
    const path = assignedKeyPath(table, line)
    if (path[0] === root && path.length === 1) {
      return null
    }
    const own = path[0] === root && names.has(path[1] ?? '')
    // A value can run over several lines (a multiline string or array); remove all of them.
    state = updateTomlLineScanState(state, line)
    removed[index] = own
    while (own && !isTomlStructuralLine(state) && index + 1 < lines.length) {
      index += 1
      removed[index] = true
      state = updateTomlLineScanState(state, bare[index]!)
    }
  }
  if (tableRemoved) {
    keepTrailingComments(lines.length - 1, removed, restorable)
  }
  absorbBlankLinesAboveRemovedRuns(bare, removed)
  return lines.filter((_, index) => !removed[index]).join('')
}

/** The full path a `key = value` line sets, or `[]` for any other line. */
function assignedKeyPath(table: readonly string[] | null, line: string): string[] {
  const key = parseTomlKeyPath(line)
  return table && key && line.slice(key.end).trimStart().startsWith('=')
    ? [...table, ...key.segments]
    : []
}

/** Comments right above a header belong to it, so they go when it goes. */
function lineAboveAttachedComments(bare: readonly string[], header: number): number {
  let above = header - 1
  while (above >= 0 && isComment(bare[above]!)) {
    above--
  }
  return above
}

/** Hands back the comments and blanks that end a removed table at line `last`. */
function keepTrailingComments(
  last: number,
  removed: boolean[],
  restorable: readonly boolean[]
): void {
  for (let back = last; back >= 0 && removed[back] && restorable[back]; back--) {
    removed[back] = false
  }
}

// A removed run between blank lines (or at the end) would leave a double gap behind.
export function absorbBlankLinesAboveRemovedRuns(
  bare: readonly string[],
  removed: boolean[]
): void {
  for (let index = 0; index < bare.length; index++) {
    if (!removed[index] || (index > 0 && removed[index - 1])) {
      continue
    }
    let end = index
    while (end + 1 < bare.length && removed[end + 1]) {
      end += 1
    }
    const after = end + 1
    if (after < bare.length && !isBlank(bare[after]!)) {
      continue
    }
    for (let back = index - 1; back >= 0 && isBlank(bare[back]!); back--) {
      removed[back] = true
    }
  }
}
