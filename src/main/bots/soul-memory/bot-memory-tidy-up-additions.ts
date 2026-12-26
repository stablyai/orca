// When a tidy-up draft adds more lines than a night allows, keep every topic pointer and the
// earliest additions that fit, or return null if the topic pointers alone exceed the limit.
import {
  botMemoryFactKeys,
  botMemoryLineKey,
  parseBotMemoryFacts
} from '../../../shared/bot-memory-lines'

const POINTER = /memory\/[a-z0-9-]+\.md/
const keyOf = (line: string): string | null => botMemoryLineKey({ line, after: null })

/** Drops excess new lines from `index`, keeping every topic pointer first, then draft order.
 *  Returns null when distinct topic pointers alone exceed `max`. */
export function trimExcessAdditions(before: string, index: string, max: number): string | null {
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
  for (const entry of addedRows) {
    if (!POINTER.test(entry.raw) || seen.has(entry.key)) {
      continue
    }
    if (keep.size >= max) {
      return null
    }
    seen.add(entry.key)
    keep.add(entry.line)
  }
  for (const entry of addedRows) {
    if (keep.size >= max) {
      break
    }
    if (seen.has(entry.key)) {
      continue
    }
    seen.add(entry.key)
    keep.add(entry.line)
  }
  const drop = new Set(
    addedRows.filter((entry) => !keep.has(entry.line)).map((entry) => entry.line)
  )
  return rows.filter((_, at) => !drop.has(at)).join('\n')
}
