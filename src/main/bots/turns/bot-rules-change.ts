// The lines of Tools and Rules that differ between two texts, as an update sends them: each change
// under its heading, with enough unchanged context to place it, or nothing when that is not safe.

import { diffArrays } from 'diff'

/** Counts non-blank lines within each `## ` heading section so `Add:` anchors are checked for uniqueness. */
function sectionLineCounts(text: string): Map<string, Map<string, number>> {
  const counts = new Map<string, Map<string, number>>()
  let heading = ''
  for (const line of text.split('\n')) {
    if (line.trim() === '') {
      continue
    }
    if (line.startsWith('## ')) {
      heading = line
      continue
    }
    let section = counts.get(heading)
    if (!section) {
      section = new Map()
      counts.set(heading, section)
    }
    section.set(line, (section.get(line) ?? 0) + 1)
  }
  return counts
}

/** The lines of `now` that differ from `had`, each run under its heading; null when that is not
 *  under half of `now` whole, only blank lines differ, a line moved, an insertion cannot be
 *  uniquely anchored in its section, or a replaced or removed line repeats in its section. */
export function rulesChange(had: string, now: string): string | null {
  const changes = diffArrays(had.split('\n'), now.split('\n'))
  const counts = sectionLineCounts(had)
  const parts: string[] = []
  const allRemoved = new Set<string>()
  const allAdded = new Set<string>()
  let heading: string | null = null
  let said: string | null = null
  let lastUnchanged: string | null = null
  let removed: string[] = []
  let added: string[] = []
  let ambiguous = false
  const isUniqueInSection = (line: string | null): line is string =>
    line !== null && (counts.get(heading ?? '')?.get(line) ?? 0) === 1
  // `Replace:` and `Remove:` name a line by its text, so a line the section holds twice is ambiguous.
  const repeatsInSection = (line: string): boolean =>
    (counts.get(heading ?? '')?.get(line) ?? 0) > 1
  const nextUnchangedInSection = (fromIndex: number): string | null => {
    for (let i = fromIndex; i < changes.length; i += 1) {
      if (changes[i].added || changes[i].removed) {
        continue
      }
      for (const line of changes[i].value) {
        if (line.trim() === '') {
          continue
        }
        return line.startsWith('## ') ? null : line
      }
    }
    return null
  }
  const flush = (nextIndex: number): void => {
    if (removed.length > 0 || added.length > 0) {
      if (heading !== null && heading !== said) {
        parts.push(heading)
        said = heading
      }
      if (removed.some(repeatsInSection)) {
        ambiguous = true
      }
      if (removed.length > 0 && added.length > 0) {
        parts.push('Replace:', ...removed, 'With:', ...added)
      } else if (removed.length > 0) {
        parts.push('Remove:', ...removed)
      } else if (isUniqueInSection(lastUnchanged)) {
        parts.push('After:', lastUnchanged, 'Add:', ...added)
      } else {
        const after = nextUnchangedInSection(nextIndex)
        if (isUniqueInSection(after)) {
          parts.push('Before:', after, 'Add:', ...added)
        } else {
          ambiguous = true
        }
      }
      for (const line of removed) {
        allRemoved.add(line)
      }
      for (const line of added) {
        allAdded.add(line)
      }
    }
    removed = []
    added = []
  }
  for (let i = 0; i < changes.length; i += 1) {
    const change = changes[i]
    const lines = change.value.filter((line) => line.trim() !== '')
    if (change.added) {
      added.push(...lines)
    } else if (change.removed) {
      removed.push(...lines)
    } else {
      flush(i)
      for (const line of lines) {
        if (line.startsWith('## ')) {
          heading = line
          lastUnchanged = null
        } else {
          lastUnchanged = line
        }
      }
    }
  }
  flush(changes.length)
  if (ambiguous || [...allRemoved].some((line) => allAdded.has(line))) {
    return null
  }
  const text = parts.join('\n')
  return parts.length > 0 && text.length * 2 < now.length ? text : null
}
