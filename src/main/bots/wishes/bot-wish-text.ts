// What a wish makes of the bot's soul or memory as it is now: whole lines compared as plain text.
import {
  addBotMemoryFact,
  applyBotMemoryChange,
  botMemoryChange,
  dropBotMemoryFact,
  editBotMemoryFact,
  parseBotMemoryFacts
} from '#shared/bot-memory-lines'
import { botMemoryLineFact } from '#shared/bot-memory-line-fact'
import type { BotWishEdit, BotWishFit, BotWishPage } from '#shared/bots/wishes/bot-wish'
import type { StoredWish } from './bot-wish-store'

export type BotWishReading = Pick<BotWishPage, 'text' | 'today'> & { fit: BotWishFit }

/** The text with the edit made; 'there' when it has it already, null when its lines aren't there once. */
type Edited = { text: string } | 'there' | null

const LINE_BREAK = /\r?\n/
const HAS_WORDS = /[\p{L}\p{N}]/u

/** Each line with its own line break, so every other line stays byte for byte. */
const rawLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
const bare = (line: string): string => line.replace(/\r?\n$/, '')

function editSoul(text: string, { old, next }: BotWishEdit): Edited {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const raw = rawLines(text)
  const lines = raw.map(bare)
  const added = next === '' ? [] : next.split(LINE_BREAK)
  const starts = (block: string[]): number[] =>
    lines.flatMap((_line, start) =>
      block.every((line, offset) => lines[start + offset] === line) ? [start] : []
    )
  const written = added.map((line) => `${line}${eol}`)
  if (old === '') {
    if (starts(added).length > 0) {
      return 'there'
    }
    const end = text === '' || text.endsWith('\n') ? '' : eol
    return added.some((line) => HAS_WORDS.test(line) && lines.includes(line))
      ? null
      : { text: `${text}${end}${written.join('')}` }
  }
  const was = old.split(LINE_BREAK)
  const [at, ...others] = starts(was)
  return at === undefined || others.length > 0
    ? null
    : { text: raw.toSpliced(at, was.length, ...written).join('') }
}

/** Its record knows a fact by its words, dates and spacing aside. */
function editMemory(text: string, { old, next }: BotWishEdit, date: string): Edited {
  const fact = botMemoryLineFact(next).text
  if (old.trim() === '') {
    const added = addBotMemoryFact(text, fact, date)
    return added === text ? 'there' : { text: added }
  }
  const was = botMemoryLineFact(old).text
  const first = parseBotMemoryFacts(text).find((entry) => entry.text === was)
  if (!first) {
    return null
  }
  if (fact && dropBotMemoryFact(`- ${fact}`, was).dropped > 0) {
    return 'there'
  }
  const edited = fact ? editBotMemoryFact(text, first, fact) : text
  // As Forget does: a fact goes with every line that states it.
  return fact && edited === text ? null : { text: dropBotMemoryFact(edited, was).text }
}

export function readBotWish(
  { file, edits, date }: Pick<StoredWish, 'file' | 'edits' | 'date'>,
  before: string
): BotWishReading {
  const soul = file === 'soul'
  // Edits of several facts at once could take out one that another puts in.
  if (!soul && edits.some(({ old, next }) => edits.length > 1 || LINE_BREAK.test(old + next))) {
    return { fit: 'changed' }
  }
  let after = before
  for (const edit of edits) {
    const edited = soul ? editSoul(after, edit) : editMemory(after, edit, date)
    if (!edited) {
      return { fit: 'changed' }
    }
    after = edited === 'there' ? after : edited.text
  }
  if (!soul) {
    // As its record writes it, so the page shows the very text that is saved.
    after = applyBotMemoryChange(before, botMemoryChange(before, after))
  }
  return after === before ? { fit: 'there' } : { fit: 'fits', text: { before, after } }
}

/** The one line an edit list replaces or takes out, and with what; null when it is about anything else. */
function singleLine(edits: readonly BotWishEdit[]): BotWishEdit | null {
  const [edit, ...more] = edits
  return edit?.old && more.length === 0 && !LINE_BREAK.test(edit.old + edit.next) ? edit : null
}

/** Today's line in the place of the one a wish names, and the text with the wish there instead. Only when both
 *  changes are about one and the same single line, the one approved since stands there once, and a yes
 *  changes nothing but that line. */
export function readNewerLine(
  wish: StoredWish,
  text: string,
  others: readonly StoredWish[]
): Pick<BotWishReading, 'text' | 'today'> {
  const edit = singleLine(wish.edits)
  if (!edit) {
    return {}
  }
  // Of the memory, as many as a yes takes out.
  const times = (line: string, within = text): number =>
    wish.file === 'soul'
      ? within.split(LINE_BREAK).filter((other) => other === line).length
      : dropBotMemoryFact(within, line).dropped
  const [newer, ...competing] = others.filter(
    ({ file, edits, decided }) =>
      file === wish.file &&
      decided?.how === 'yes' &&
      decided.at > wish.createdAt &&
      edits.some(({ old }) => times(edit.old, old) > 0)
  )
  const line = newer && singleLine(newer.edits)?.next
  if (!line || competing.length > 0 || times(edit.old) > 0 || times(line) !== 1) {
    return {}
  }
  const placed = readBotWish({ ...wish, edits: [{ ...edit, old: line }] }, text).text
  if (!placed) {
    return {}
  }
  const [was, now] = [rawLines(placed.before), rawLines(placed.after)]
  const at = was.findIndex((other) => times(line, other) > 0)
  const shown = edit.next ? now.slice(at, at + 1) : []
  const onlyThat =
    was.toSpliced(at, 1, ...shown).join('') === placed.after &&
    shown.length === (edit.next ? 1 : 0) &&
    shown.every((other) => times(edit.next, other) === 1)
  return onlyThat ? { today: { line, askedBy: newer.askedBy }, text: placed } : {}
}
