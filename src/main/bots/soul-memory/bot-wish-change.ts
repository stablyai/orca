// What a wish makes of the bot's soul or memory as it is now: a plain text comparison of whole lines.
import { addBotMemoryFact, botMemoryDate } from '#shared/bot-memory-lines'
import type { BotItemWishEdit, BotItemWishFile } from '#shared/bots/items/bot-item-wish'

export type BotWishChange =
  | { kind: 'change'; text: string }
  /** The text already has what the wish asks for. */
  | { kind: 'saved' }
  /** Only lines to remove, and they are no longer there. */
  | { kind: 'gone' }
  /** A line to change no longer stands there exactly once. */
  | { kind: 'conflict' }

/** Where `block` stands in `lines`, whole lines only. */
function placesOf(lines: readonly string[], block: readonly string[]): number[] {
  return lines.flatMap((_line, at) =>
    block.length > 0 && block.every((line, offset) => lines[at + offset] === line) ? [at] : []
  )
}

const blockOf = (text: string): string[] => (text === '' ? [] : text.split(/\r?\n/))

function madeEdit(
  text: string,
  { old, next }: BotItemWishEdit,
  file: BotItemWishFile
): BotWishChange {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const [was, wanted] = [blockOf(old), blockOf(next)]
  const [oldAt, nextAt] = [placesOf(lines, was), placesOf(lines, wanted)]
  if (was.length === 0) {
    if (file === 'memory') {
      const added = wanted.reduceRight(
        (sum, fact) => addBotMemoryFact(sum, fact, botMemoryDate(new Date())),
        text
      )
      return added === text ? { kind: 'saved' } : { kind: 'change', text: added }
    }
    const missing = wanted.filter((line) => !lines.includes(line))
    const body = text.trimEnd()
    return missing.length === 0
      ? { kind: 'saved' }
      : { kind: 'change', text: `${body}${body && eol}${missing.join(eol)}${eol}` }
  }
  // An old line kept inside the new ones stands there after the save too.
  const keptIn = placesOf(wanted, was).length
  if (nextAt.length > 0 && oldAt.length === nextAt.length * keptIn) {
    return { kind: 'saved' }
  }
  const [at] = oldAt
  if (at === undefined && wanted.length === 0) {
    return { kind: 'gone' }
  }
  // Never a second copy of a line: one of the new ones may be there from an earlier save.
  const copies = wanted.some(
    (line) => /[\p{L}\p{N}]/u.test(line) && !was.includes(line) && lines.includes(line)
  )
  if (at === undefined || oldAt.length > 1 || copies) {
    return { kind: 'conflict' }
  }
  return { kind: 'change', text: lines.toSpliced(at, was.length, ...wanted).join(eol) }
}

export function botWishChange(
  text: string,
  { file, edits }: { file: BotItemWishFile; edits: readonly BotItemWishEdit[] }
): BotWishChange {
  let made = text
  const kinds = new Set<BotWishChange['kind']>()
  for (const edit of edits) {
    const change = madeEdit(made, edit, file)
    kinds.add(change.kind)
    made = change.kind === 'change' ? change.text : made
  }
  return kinds.has('conflict')
    ? { kind: 'conflict' }
    : kinds.has('change')
      ? { kind: 'change', text: made }
      : { kind: kinds.has('saved') ? 'saved' : 'gone' }
}
