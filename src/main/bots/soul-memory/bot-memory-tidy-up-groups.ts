// The copies of each fact a tidy-up takes out, checked against MEMORY.md as it is when it writes.
import { botMemoryLineKey } from '#shared/bot-memory-lines'

const keyOf = (line: string): string => botMemoryLineKey({ line, after: null }) ?? line.trim()

/** The lines stating each fact `lines` holds, by its words, exactly as written: the apply checks
 *  the live file still has exactly these, so a copy rewritten or added since (say, undated by the
 *  owner) is never taken with them. */
export function lineGroups(lines: readonly string[]): Map<string, string[]> {
  const groups = new Map<string, string[]>()
  for (const line of lines) {
    const group = groups.get(keyOf(line))
    if (group) {
      group.push(line.trimEnd())
    } else {
      groups.set(keyOf(line), [line.trimEnd()])
    }
  }
  return new Map([...groups].map(([key, group]) => [key, group.toSorted()]))
}

/** Whether `file` still has exactly `groups`' lines for each fact, as written: a copy added,
 *  undated or rewritten since the run read the file means it must not take them. */
export function liveGroupsMatch(
  groups: ReadonlyMap<string, readonly string[]>,
  file: string
): boolean {
  const live = new Map<string, string[]>()
  for (const line of file.split(/\r?\n/)) {
    const key = botMemoryLineKey({ line, after: null })
    if (key !== null && groups.has(key)) {
      const group = live.get(key)
      if (group) {
        group.push(line.trimEnd())
      } else {
        live.set(key, [line.trimEnd()])
      }
    }
  }
  return [...groups].every(
    ([key, lines]) => JSON.stringify(live.get(key)?.toSorted() ?? []) === JSON.stringify(lines)
  )
}
