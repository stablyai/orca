import { parse as parseToml } from 'smol-toml'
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
import { isPlainRecord } from '../../../shared/validation/plain-record'
import { absorbBlankLinesAboveRemovedRuns } from './toml-mcp-server-removal'

const isBlank = (line: string): boolean => line.trim() === ''
const isComment = (line: string): boolean => line.trim().startsWith('#')

/** The `root` array's entry names in file order, or null when it isn't an array of tables. */
function entryNames(text: string, root: string): string[] | null {
  try {
    const parsed: unknown = parseToml(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
    const list = isPlainRecord(parsed) ? parsed[root] : undefined
    return Array.isArray(list)
      ? list.map((entry) =>
          isPlainRecord(entry) && typeof entry.name === 'string' ? entry.name : ''
        )
      : null
  } catch {
    return null
  }
}

/**
 * Removes the `[[<root>]]` entries whose `name` is in `names` (Mistral Vibe's `[[mcp_servers]]`),
 * each with the `[<root>.<key>]` tables under it, as a text splice that keeps every other byte.
 * Comments after a removed entry stay, except a run directly above the next removed one.
 * Null when the list is written inline (`<root> = [ … ]`), which no line splice can edit.
 */
export function removeTomlMcpServerListEntries(
  text: string,
  root: string,
  names: ReadonlySet<string>
): string | null {
  const listed = entryNames(text, root)
  if (!listed) {
    return null
  }
  // Each line keeps its terminator, so joining the kept lines restores the bytes exactly.
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const bare = lines.map((line) => line.replace(/\r?\n$/, ''))
  const removed: boolean[] = lines.map(() => false)
  // Comments and blanks outside multiline values; only these can be handed back.
  const restorable: boolean[] = lines.map(() => false)
  let entry = -1
  let inList = false
  let topLevel = true
  let removing = false
  let state = createTomlLineScanState()
  for (let index = 0; index < lines.length; index++) {
    const line = bare[index]!
    if (!isTomlStructuralLine(state)) {
      removed[index] = removing
      state = updateTomlLineScanState(state, line)
      continue
    }
    restorable[index] = isBlank(line) || isComment(line)
    const header = getTomlTableHeader(line)
    if (header) {
      const path = parseTomlTableHeaderPath(header)
      if (!path) {
        return null
      }
      topLevel = false
      if (path.segments[0] === root && path.segments.length === 1 && path.isArray) {
        entry += 1
        inList = true
      } else if (path.segments[0] === root) {
        // A `[root.key]` table belongs to the entry above it; with none, the list isn't one.
        if (!inList) {
          return null
        }
      } else {
        inList = false
      }
      const nextRemoved = inList && names.has(listed[entry] ?? '')
      if (removing) {
        // Trailing comments and blanks of a removed entry stay unless attached to a removed header.
        let back = index - 1
        while (nextRemoved && back >= 0 && isComment(bare[back]!)) {
          back--
        }
        for (; back >= 0 && removed[back] && restorable[back]; back--) {
          removed[back] = false
        }
      }
      removing = nextRemoved
      removed[index] = removing
      state = updateTomlLineScanState(state, line)
      continue
    }
    removed[index] = removing
    if (!removing && topLevel && parseTomlKeyPath(line)?.segments[0] === root) {
      return null
    }
    state = updateTomlLineScanState(state, line)
  }
  if (entry + 1 !== listed.length) {
    return null
  }
  if (removing) {
    for (let back = lines.length - 1; back >= 0 && removed[back] && restorable[back]; back--) {
      removed[back] = false
    }
  }
  absorbBlankLinesAboveRemovedRuns(bare, removed)
  return lines.filter((_, index) => !removed[index]).join('')
}
