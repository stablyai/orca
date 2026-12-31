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

/** Today's line in the place of the one a wish names, and the text with the wish there instead. Only when that
 *  is certain: the named line is gone, exactly one wish approved since took it, and what that one put there
 *  stands once. */
export function readNewerLine(
  wish: StoredWish,
  text: string,
  others: readonly StoredWish[]
): Pick<BotWishReading, 'text' | 'today'> {
  const [edit, ...more] = wish.edits
  if (!edit?.old || more.length > 0) {
    return {}
  }
  const soul = wish.file === 'soul'
  const key = (lines: string): string =>
    soul ? lines.split(LINE_BREAK).join('\n') : botMemoryLineFact(lines).text
  const facts = soul ? [] : parseBotMemoryFacts(text)
  const times = (lines: string): number =>
    soul
      ? `\n${key(text)}\n`.split(`\n${key(lines)}\n`).length - 1
      : facts.filter((fact) => fact.text === key(lines)).length
  const [newer, ...competing] = others.flatMap(({ file, edits, askedBy, decided }) =>
    file === wish.file && decided?.how === 'yes' && decided.at > wish.createdAt
      ? edits
          .filter(({ old }) => old && key(old) === key(edit.old))
          .map(({ next }) => ({ line: next, askedBy }))
      : []
  )
  if (!newer?.line || competing.length > 0 || times(edit.old) > 0 || times(newer.line) !== 1) {
    return {}
  }
  const placed = readBotWish({ ...wish, edits: [{ ...edit, old: newer.line }] }, text)
  return placed.text ? { today: newer, text: placed.text } : {}
}
