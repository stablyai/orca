// When a tidy-up draft adds more lines than a night allows, keep every filed topic's pointer and
// the earliest additions that fit, instead of refusing the whole draft.
import {
  botMemoryFactKeys,
  botMemoryLineKey,
  parseBotMemoryFacts
} from '../../../shared/bot-memory-lines'

const POINTER_TOPIC = /memory\/([a-z0-9-]+)\.md/g
const keyOf = (line: string): string | null => botMemoryLineKey({ line, after: null })

/** Drops excess new lines from `index`, keeping each filed topic's pointer first, then draft order. */
export function trimExcessAdditions(
  before: string,
  index: string,
  filedTopics: ReadonlySet<string>,
  max: number
): string {
  const rows = index.split(/\r?\n/)
  const beforeKeys = botMemoryFactKeys(before)
  const addedRows = parseBotMemoryFacts(index).flatMap((fact) => {
    const key = keyOf(rows[fact.line])
    return key !== null && !beforeKeys.has(key)
      ? [{ line: fact.line, key, raw: rows[fact.line] }]
      : []
  })
  const keep = new Set<number>()
  const seen = new Set<string>()
  const take = (entry: { line: number; key: string }): boolean => {
    if (keep.size >= max || seen.has(entry.key)) {
      return false
    }
    seen.add(entry.key)
    keep.add(entry.line)
    return true
  }
  const uncovered = new Set(filedTopics)
  for (const entry of addedRows) {
    const matched = [...entry.raw.matchAll(POINTER_TOPIC)]
      .map((match) => match[1])
      .filter((name) => uncovered.has(name))
    if (matched.length > 0 && take(entry)) {
      matched.forEach((name) => uncovered.delete(name))
    }
  }
  for (const entry of addedRows) {
    take(entry)
  }
  const drop = new Set(
    addedRows.filter((entry) => !keep.has(entry.line)).map((entry) => entry.line)
  )
  return rows.filter((_, at) => !drop.has(at)).join('\n')
}
