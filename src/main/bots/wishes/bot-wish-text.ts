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

export type BotWishReading = Pick<BotWishPage, 'text'> & { fit: BotWishFit }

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
  const added = next === '' ? [] : next.split(LINE_BREAK).map((line) => `${line}${eol}`)
  if (old === '') {
    const known = next.split(LINE_BREAK).filter((line) => HAS_WORDS.test(line))
    const standing = known.filter((line) => lines.includes(line)).length
    return standing > 0 && standing === known.length
      ? 'there'
      : standing > 0
        ? null
        : { text: `${text}${text === '' || text.endsWith('\n') ? '' : eol}${added.join('')}` }
  }
  const was = old.split(LINE_BREAK)
  const [at, ...others] = lines.flatMap((_line, start) =>
    was.every((line, offset) => lines[start + offset] === line) ? [start] : []
  )
  return at === undefined || others.length > 0
    ? null
    : { text: raw.toSpliced(at, was.length, ...added).join('') }
}

/** One line of a memory edit; its record knows a fact by its words, dates and spacing aside. */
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

/** A memory edit line by line, the last first: a new fact goes above the ones before it. */
function memoryLines({ old, next }: BotWishEdit): BotWishEdit[] {
  const [was, now] = [old.split(LINE_BREAK), next.split(LINE_BREAK)]
  return Array.from({ length: Math.max(was.length, now.length) }, (_line, at) => ({
    old: was[at] ?? '',
    next: now[at] ?? ''
  })).toReversed()
}

export function readBotWish(
  { file, edits, date }: Pick<StoredWish, 'file' | 'edits' | 'date'>,
  before: string
): BotWishReading {
  const soul = file === 'soul'
  let after = before
  for (const edit of soul ? edits : edits.flatMap(memoryLines)) {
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
