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

/** What approved wishes changed in the same text, oldest first. */
type ApprovedEdit = BotWishEdit & { askedBy: string | null }

export type BotWishReading = Pick<BotWishPage, 'text' | 'today'> & { fit: BotWishFit }

/** The text with the edit made; 'there' when it has it already, null when its lines aren't there once. */
type Edited = { text: string } | 'there' | null

const HAS_WORDS = /[\p{L}\p{N}]/u

/** Each line with its own line break, so every other line stays byte for byte. */
const rawLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
const bare = (line: string): string => line.replace(/\r?\n$/, '')

function editSoul(text: string, { old, next }: BotWishEdit): Edited {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const raw = rawLines(text)
  const lines = raw.map(bare)
  const added = next === '' ? [] : next.split('\n').map((line) => `${line}${eol}`)
  if (old === '') {
    const known = next.split('\n').filter((line) => HAS_WORDS.test(line))
    const standing = known.filter((line) => lines.includes(line)).length
    return standing === known.length
      ? 'there'
      : standing > 0
        ? null
        : { text: `${text}${text === '' || text.endsWith('\n') ? '' : eol}${added.join('')}` }
  }
  const was = old.split('\n')
  const [at, ...others] = lines.flatMap((_line, start) =>
    was.every((line, offset) => lines[start + offset] === line) ? [start] : []
  )
  return at === undefined || others.length > 0
    ? null
    : { text: raw.toSpliced(at, was.length, ...added).join('') }
}

function editMemory(text: string, { old, next }: BotWishEdit, date: string): Edited {
  const fact = botMemoryLineFact(next).text
  if (old === '') {
    const added = addBotMemoryFact(text, fact, date)
    return added === text ? 'there' : { text: added }
  }
  const was = botMemoryLineFact(old).text
  const first = parseBotMemoryFacts(text).find((entry) => entry.text === was)
  // As Forget does: a fact goes with every line that states it.
  return first
    ? { text: dropBotMemoryFact(fact ? editBotMemoryFact(text, first, fact) : text, was).text }
    : null
}

/** The line that stands where `old` stood: only what approved wishes say they made of it. */
function replacedBy(old: string, approved: readonly ApprovedEdit[]): ApprovedEdit | undefined {
  let last: ApprovedEdit | undefined
  let line = old
  for (const edit of approved) {
    if (edit.old !== '' && edit.old === line) {
      last = edit
      line = edit.next
    }
  }
  return last
}

export function readBotWish(
  { file, edits, date }: Pick<StoredWish, 'file' | 'edits' | 'date'>,
  before: string,
  approved: readonly ApprovedEdit[]
): BotWishReading {
  const made = (text: string, edit: BotWishEdit): Edited =>
    file === 'soul' ? editSoul(text, edit) : editMemory(text, edit, date)
  let after = before
  let today: ApprovedEdit | undefined
  for (const edit of edits) {
    let edited = made(after, edit)
    const now = edited ? undefined : replacedBy(edit.old, approved)
    if (now && now.next !== '') {
      const replaced = made(after, { ...edit, old: now.next })
      edited = replaced && now.next === edit.next ? 'there' : replaced
      today = edited === 'there' ? today : now
    }
    if (!edited) {
      return { fit: 'changed' }
    }
    after = edited === 'there' ? after : edited.text
  }
  if (file === 'memory') {
    // As its record writes it, so the page shows the very text that is saved.
    after = applyBotMemoryChange(before, botMemoryChange(before, after))
  }
  if (after === before) {
    return { fit: 'there' }
  }
  return {
    fit: today ? 'replaces' : 'fits',
    text: { before, after },
    ...(today ? { today: { text: today.next, askedBy: today.askedBy } } : {})
  }
}
