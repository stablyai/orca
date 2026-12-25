// A chat that rewrites MEMORY.md from what it read at its start can put back lines a tidy-up moved out
// since. At its turn end such a line is kept out of MEMORY.md and filed in memory/archive.md instead,
// unless its owner's own words in that turn ask for it.
import { join } from 'node:path'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { botMemoryLineFact } from '../../../shared/bot-memory-line-fact'
import { botMemoryDate, botMemoryLineKey } from '../../../shared/bot-memory-lines'
import type { BotMemoryHistoryRow } from '../../../shared/bots/soul-memory/bot-memory-history'
import type { BotHomeFilesystem } from '../workspaces/bot-home'
import type { BotMemoryRecord } from './bot-memory-record'
import { keyWords, lineCoverage, lineWords, wordSimilarity } from './bot-memory-line-words'
import { ownerTypedWords, TIDY_UP_OPS_PILOT_FILE } from './bot-memory-ops-pilot'
import { ownerChatLines, TIDY_UP_ARCHIVE } from './bot-memory-tidy-up'
import { tidyUpFileText } from './bot-memory-tidy-up-draft'

export const READD_GUARD_MS = 14 * 24 * 60 * 60 * 1000
const SAME_LINE = 0.8
/** Share of the line's key words the owner's own words must hold for the owner to have asked. */
const OWNER_ASKED = 0.5

/** A fact's words for matching; its whole text when it has none, never empty for a real line. */
const plainText = (text: string): string =>
  lineWords(text).join(' ') || text.replace(/\s+/g, ' ').trim().toLowerCase()

/** What a near match compares: the whole line, and the fact without its source mark. The fact's date
 *  counts as one word that any date matches. */
const matchWords = (line: string, text: string) => ({
  line: keyWords(line),
  fact: keyWords(text).add('<date>'),
  numbers: new Set<string>(text.match(/\p{N}+/gu))
})

/** Each fact has a number the other lacks, like another PR number or value. A number on one side
 *  only is a detail added or dropped, such as the date on a line copied back from the archive. */
const numbersConflict = (x: ReadonlySet<string>, y: ReadonlySet<string>): boolean =>
  [...x].some((number) => !y.has(number)) && [...y].some((number) => !x.has(number))

const factKey = (line: string): string => botMemoryLineKey({ line, after: null }) ?? line.trim()

/** The lines of `added` a tidy-up moved out of MEMORY.md in the last two weeks, by their words or
 *  near enough, that `ownerWords` doesn't ask for. */
export function linesToKeepOut(
  added: readonly string[],
  history: readonly BotMemoryHistoryRow[],
  ownerWords: string,
  now: number
): string[] {
  const undosOf = new Map<string, BotMemoryHistoryRow[]>()
  for (const row of history) {
    if (row.by.kind === 'undo') {
      const list = undosOf.get(row.by.of)
      if (list) {
        list.push(row)
      } else {
        undosOf.set(row.by.of, [row])
      }
    }
  }
  const isUndone = (
    rowId: string,
    key: string,
    restoredIn: 'added' | 'removed',
    seen = new Set<string>()
  ): boolean => {
    if (seen.has(rowId)) {
      return false
    }
    seen.add(rowId)
    const opposite = restoredIn === 'added' ? 'removed' : 'added'
    const undone = (undosOf.get(rowId) ?? []).some(
      (undo) =>
        undo.change[restoredIn].some(({ line }) => factKey(line) === key) &&
        !isUndone(undo.id, key, opposite, seen)
    )
    seen.delete(rowId)
    return undone
  }
  const moved = history
    .filter((row) => row.by.kind === 'tidy-up' && row.at >= now - READD_GUARD_MS)
    .flatMap((row) =>
      row.change.removed
        .filter(({ line }) => !isUndone(row.id, factKey(line), 'added'))
        .map(({ line }) => line)
    )
  if (moved.length === 0) {
    return []
  }
  const movedFacts = moved.map((line) => ({ line, text: botMemoryLineFact(line).text }))
  const words = new Set(movedFacts.map(({ text }) => plainText(text)).filter((word) => word !== ''))
  const movedWords = movedFacts.map(({ line, text }) => matchWords(line, text))
  return added.filter((line) => {
    const { date, text } = botMemoryLineFact(line)
    const mine = matchWords(line, text)
    return (
      (words.has(plainText(text)) ||
        movedWords.some(
          (old) =>
            !numbersConflict(old.numbers, mine.numbers) &&
            wordSimilarity(old.line, mine.line) >= SAME_LINE &&
            // A shared source mark alone can't make two facts alike. An undated line skips this: no
            // tidy-up would take it out again.
            (date === null || wordSimilarity(old.fact, mine.fact) >= SAME_LINE)
        )) &&
      lineCoverage(text, ownerWords) < OWNER_ASKED
    )
  })
}

type GuardFilesystem = Pick<BotHomeFilesystem, 'readText' | 'replaceText' | 'writeText'> &
  Partial<Pick<BotHomeFilesystem, 'makeDirectory' | 'statFile'>>

/** What a pilot bot's turn end keeps out of what it added, filed in the archive first so a line
 *  is never lost; undefined off the pilot. */
export async function readdGuard(
  fs: GuardFilesystem,
  { botId, folder }: { botId: string; folder: string },
  record: Pick<BotMemoryRecord, 'history'>,
  turn: readonly AgentJournalRenderItem[],
  now = Date.now()
): Promise<((added: string[]) => Promise<string[]>) | undefined> {
  const marker = join(folder, TIDY_UP_OPS_PILOT_FILE)
  const pilot = fs.statFile ? await fs.statFile(marker) : await fs.readText(marker)
  if (pilot === null) {
    return undefined
  }
  return async (added) => {
    // Only the owner's lines are read, and those need no turn records.
    const lines = ownerChatLines({ items: turn, submissions: [] }, 0)
    const owner = ownerTypedWords([{ title: null, lines }])
    const rows = await record.history(botId).catch(() => [])
    const out = linesToKeepOut(added, rows, owner.flat().join('\n'), now)
    const today = botMemoryDate(new Date(now))
    return out.length > 0 && (await fileKeptOutLines(fs, folder, out, today)) ? out : []
  }
}

/** What a turn end keeps out of the lines it added: those a change took out after `version`, back
 *  from a copy the agent read before (their removal is in history), then what `guard` keeps out of
 *  the rest. */
export function turnEndKeepOut(
  record: Pick<BotMemoryRecord, 'removedSince'>,
  { botId }: { botId: string },
  version: number,
  guard: ((added: string[]) => Promise<string[]>) | undefined
): (added: string[]) => Promise<string[]> {
  return async (added) => {
    const removed = record.removedSince(botId, version, added)
    const out = new Set(removed)
    const rest = added.filter((line) => !out.has(line))
    return [...removed, ...(guard && rest.length > 0 ? await guard(rest) : [])]
  }
}

/** Files lines a turn end kept out into memory/archive.md, so none is lost; false when it can't. */
export async function fileKeptOutLines(
  fs: GuardFilesystem,
  folder: string,
  lines: readonly string[],
  today: string
): Promise<boolean> {
  // Any write failure keeps the line in MEMORY.md: it is taken out only once it is filed.
  try {
    const path = join(folder, 'memory', `${TIDY_UP_ARCHIVE}.md`)
    const marked = lines.map((line) => `${line.trimEnd()} \u00b7 kept out ${today}`)
    await fs.makeDirectory?.(join(folder, 'memory'))
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const before = await fs.readText(path)
      const next = tidyUpFileText(TIDY_UP_ARCHIVE, before, marked)
      if (next === null) {
        return true
      }
      const wrote =
        before === null
          ? await fs.writeText(path, next, { exclusive: true })
          : await fs.replaceText(path, before, next)
      if (wrote) {
        return true
      }
    }
    return false
  } catch (error) {
    console.warn('[bots] could not file kept-out memory lines', error)
    return false
  }
}
