// A tidy-up's draft: the new MEMORY.md, lines to file into memory/<topic>.md, and the lines a newer
// one replaced. Orca checks it against the file the run read, then writes it onto the files as they
// are now, so a chat's newer change wins.
import { botMemoryLineFact } from '../../../shared/bot-memory-line-fact'
import {
  applyBotMemoryChange,
  BOT_MEMORY_INDEX_LINE_CAP,
  type BotMemoryChange,
  botMemoryChange,
  botMemoryFactKeys,
  botMemoryLineKey,
  countBotMemoryLines,
  mergeBotMemoryChanges,
  parseBotMemoryFacts
} from '../../../shared/bot-memory-lines'
import type { BotTidyUpSummary } from '../../../shared/bots/soul-memory/bot-tidy-up'
import { redactSecretLike } from '../../../shared/crash-reporting/crash-report-redaction'
import { lineGroups, liveGroupsMatch } from './bot-memory-tidy-up-groups'
import { namedLines } from './bot-memory-tidy-up-line-numbers'
import {
  TIDY_UP_ARCHIVE,
  TIDY_UP_FAILURES,
  TIDY_UP_INDEX_BLOCK,
  TIDY_UP_MAX_FILED,
  TIDY_UP_MAX_NEW_FACTS,
  TIDY_UP_REPLACED_BLOCK,
  TIDY_UP_TARGET_FACTS
} from './bot-memory-tidy-up'
export const TIDY_UP_TOPIC_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/
/** `memory/<name>.md` as a word of its own, with what joins it to the words before. */
export const TIDY_UP_TOPIC_REFERENCE =
  /(?<![\s:,;])[\s:,;]*(?<=^|[\s([`"'*])memory\/([\w-]+)\.md(?=[,;]|[)\]`"'*,;:!?.]*(?:\s|$))/gm
// Models bold or backtick a marker or its name; only a whole line naming a known block counts.
const TIDY_UP_DECORATED_MARKER =
  /^[*_`]*(BEGIN|END)[*_`]*\s+[*_`]*(MEMORY\.md|REPLACED|memory\/[^\s*`]+\.md)[*_`]*$/

/** A draft that no longer fits the file: nothing is written. */
export class TidyUpRefused extends Error {}

type TidyUpDraft = {
  index: string
  /** Lines to add to memory/<topic>.md, by topic. */
  topics: Map<string, string[]>
  /** Old MEMORY.md lines a newer line replaced. */
  replaced: string[]
}

/** What a checked draft does: its change to MEMORY.md as the run read it, and where the lines it
 *  takes out go. */
export type TidyUpPlan = {
  change: BotMemoryChange
  topics: Map<string, string[]>
  /** Keys of the lines filed into a topic, which the archive doesn't take. */
  filed: Set<string>
  /** Keys of the lines a newer one replaced. */
  replaced: Set<string>
  /** Orca cut new lines from the draft, so the next tidy-up reads its chats again. */
  moreToAdd?: boolean
  /** Ops only: keys of lines merged into one, of retired lines with why, and of lines it learned. */
  merged?: Set<string>
  retired?: Map<string, string>
  learned?: Set<string>
  merges?: number
  /** Ops and the status move: the lines of each fact they take out, as written, which the live
   *  file must still have exactly, so a copy written or changed since is never taken with them. */
  groups?: Map<string, string[]>
  /** The same for the lines a whole-file draft takes out or files. */
  unchanged?: Map<string, string[]>
}

/** The blocks the run replied with; null without a MEMORY.md block or when cut off inside a block.
 *  A later block of a name wins. */
export function tidyUpDraft(reply: string): TidyUpDraft | null {
  const blocks = new Map<string, string[]>()
  let open: { name: string; lines: string[] } | null = null
  for (const line of reply.split(/\r?\n/)) {
    const trimmed = line.trim().replace(TIDY_UP_DECORATED_MARKER, '$1 $2')
    if (open && trimmed === `END ${open.name}`) {
      blocks.set(open.name, open.lines)
      open = null
    } else if (open) {
      open.lines.push(line)
    } else if (trimmed.startsWith('BEGIN ')) {
      open = { name: trimmed.slice('BEGIN '.length).trim(), lines: [] }
    }
  }
  const index = blocks.get(TIDY_UP_INDEX_BLOCK)
  if (!index || open) {
    return null
  }
  const nonBlank = (lines: readonly string[]): string[] =>
    lines.map((line) => line.trimEnd()).filter((line) => line.trim() !== '')
  const topics = new Map<string, string[]>()
  for (const [name, lines] of blocks) {
    const topic = /^memory\/(.+)\.md$/.exec(name)?.[1]
    if (topic !== undefined) {
      topics.set(topic, nonBlank(lines))
    }
  }
  return {
    index: `${index.join('\n').trimEnd()}\n`,
    topics,
    replaced: nonBlank(blocks.get(TIDY_UP_REPLACED_BLOCK) ?? [])
  }
}

const looksSecret = (line: string): boolean => redactSecretLike(line) !== line
const keyOf = (line: string): string | null => botMemoryLineKey({ line, after: null })
const keysOf = (lines: readonly string[]): Set<string> =>
  new Set(lines.flatMap((line) => keyOf(line) ?? []))
/** The facts `text` states without a date: the owner's, which no tidy-up takes out. */
const undatedKeys = (text: string): Set<string> =>
  keysOf(
    parseBotMemoryFacts(text)
      .filter((fact) => fact.date === null)
      .map((fact) => `- ${fact.text}`)
  )

/**
 * Orca's checks on a draft against the MEMORY.md the run read: what it will do, or why nothing
 * will. Secret-looking new lines are dropped, and lines without a date are never taken out.
 */
export function checkTidyUpDraft(
  before: string,
  asked: TidyUpDraft,
  /** Topics the draft's index names that have no file. */
  missing: ReadonlySet<string> = new Set()
): { plan: TidyUpPlan } | { refused: string } {
  const { whole, refused } = namedLines(before)
  const given = asked.index.split('\n')
  const named = given.map(whole)
  const draft: TidyUpDraft = {
    index: named.join('\n'),
    topics: new Map([...asked.topics].map(([name, lines]) => [name, lines.map(whole)])),
    replaced: asked.replaced.map(whole)
  }
  // A number in a code block would read as an example, and its fact as left out.
  const kept = botMemoryFactKeys(draft.index)
  const hidden = named.some((line, at) => line !== given[at] && !kept.has(keyOf(line) ?? ''))
  if (refused() || hidden) {
    return { refused: TIDY_UP_FAILURES.noDraft }
  }
  if (
    [...draft.topics.keys()].some(
      (name) => name === TIDY_UP_ARCHIVE || !TIDY_UP_TOPIC_NAME.test(name)
    )
  ) {
    return { refused: TIDY_UP_FAILURES.badTopic }
  }
  // Dropped before the diff, so no other line is placed after one.
  const secret = new Set(
    botMemoryChange(before, draft.index)
      .added.map(({ line }) => line)
      .filter(looksSecret)
  )
  let index = draft.index
    .split('\n')
    .filter((line) => !secret.has(line))
    .join('\n')
  // Filing only copies lines out of MEMORY.md, word for word as it has them: anything new goes
  // through the index's own change, the one History records and Undo reverts.
  const rows = before.split(/\r?\n/).map((line) => line.trimEnd())
  const undated = undatedKeys(before)
  // Lines with the same words are one fact: filing one of several, an undated one or one the index
  // keeps moves none.
  const stays = new Set([...undated, ...kept])
  const lineOf = new Map<string, string>()
  for (const { line } of parseBotMemoryFacts(before)) {
    const key = keyOf(rows[line]) ?? ''
    if (lineOf.has(key)) {
      stays.add(key)
    }
    lineOf.set(key, rows[line])
  }
  const unfiled = new Set<string>()
  const topics = new Map<string, string[]>()
  for (const [name, lines] of draft.topics) {
    const copied = lines.map((line, at) =>
      at === 0 && line.startsWith('# ') ? line : lineOf.get(keyOf(line) ?? '')
    )
    if (copied.some((line) => line === undefined)) {
      return { refused: TIDY_UP_FAILURES.notCopied }
    }
    const moving = [...new Set(copied.filter((line) => line !== undefined))]
    keysOf(moving).forEach((key) => stays.has(key) && unfiled.add(key))
    topics.set(
      name,
      moving.filter((line) => !stays.has(keyOf(line) ?? ''))
    )
  }
  const filing = (lines: string[]): string[] => lines.filter((line) => !line.startsWith('# '))
  topics.forEach((lines, name) => filing(lines).length === 0 && topics.delete(name))
  // Before anything is counted: a new line keeps its words, which may be a decision, and loses only a
  // reference to a file that isn't there and won't be made. What it was to replace stays too.
  const added = new Set(botMemoryChange(before, index).added.map(({ line }) => line))
  const unlinked = (line: string): string =>
    line.replace(TIDY_UP_TOPIC_REFERENCE, (found, name: string) =>
      missing.has(name) && !topics.has(name) ? '' : found
    )
  const cut = new Set([...added].filter((line) => unlinked(line) !== line))
  index = index
    .split('\n')
    .map((line) => (cut.has(line) ? unlinked(line) : line))
    // A date alone would read as a fact without a date, which no tidy-up may take out.
    .filter((line) => !/^\s*(?:[-*]\s+)?\d{4}-\d{2}-\d{2}\s*$/.test(line))
    .join('\n')
  // Past a night's limit, every topic files its first line, so every pointer to one has its file;
  // the rest of the room goes to the first lines, and the others stay in MEMORY.md for the next.
  const replacing = keysOf(draft.replaced)
  let room =
    TIDY_UP_MAX_FILED - [...topics.values()].filter((lines) => filing(lines).length > 0).length
  if (room < 0) {
    return { refused: TIDY_UP_FAILURES.tooManyFiled }
  }
  for (const [name, lines] of topics) {
    const body = filing(lines)
    const take = Math.min(body.length, room + 1)
    room -= Math.max(take - 1, 0)
    for (const key of keysOf(body.slice(take))) {
      // A line the draft replaces goes as asked, never kept beside its correction.
      if (!replacing.has(key)) {
        unfiled.add(key)
      }
    }
    topics.set(name, [...lines.slice(0, lines.length - body.length), ...body.slice(0, take)])
  }
  const filedLines = [...topics.values()].flat()
  const filed = keysOf(filedLines)
  const diff = botMemoryChange(before, index)
  const change = {
    added: diff.added,
    removed: diff.removed.filter(({ line }) => {
      const key = keyOf(line) ?? ''
      return !undated.has(key) && !unfiled.has(key) && (cut.size === 0 || filed.has(key))
    })
  }
  const archived = change.removed.filter(({ line }) => !filed.has(keyOf(line) ?? ''))
  const facts = parseBotMemoryFacts(before).length
  if (archived.length > Math.max(Math.ceil(facts / 5), facts - TIDY_UP_TARGET_FACTS)) {
    return { refused: TIDY_UP_FAILURES.tooManyRemoved }
  }
  const maxAdded = change.removed.length + TIDY_UP_MAX_NEW_FACTS
  // By fact, not line: the writer adds a repeated fact once.
  const newFacts = [...keysOf(change.added.map(({ line }) => line))]
  const moreToAdd = newFacts.length > maxAdded
  if (moreToAdd) {
    const pointers = newFacts.filter((fact) => POINTER.test(fact))
    // A new line may be what a removed one became, so only a draft that just files is cut.
    if (archived.length > 0 || draft.replaced.length > 0 || pointers.length > maxAdded) {
      return { refused: TIDY_UP_FAILURES.tooManyAdded }
    }
    const left = new Set(
      newFacts.filter((fact) => !POINTER.test(fact)).slice(maxAdded - pointers.length)
    )
    index = index
      .split('\n')
      .filter((line) => !left.has(keyOf(line) ?? ''))
      .join('\n')
    change.added = botMemoryChange(before, index).added
  }
  const touched = keysOf([...change.removed.map(({ line }) => line), ...filedLines])
  const plan = {
    change: mergeBotMemoryChanges(change, { added: [], removed: [] }),
    topics,
    filed,
    replaced: keysOf(draft.replaced),
    moreToAdd,
    unchanged: lineGroups(rows.filter((line) => touched.has(keyOf(line) ?? '')))
  }
  // Past the cap, any shrink helps: the next night carries on from there. Measured on what the
  // writer would make of it, which keeps undated lines.
  const lines = countBotMemoryLines(applyBotMemoryChange(before, plan.change))
  if (lines > BOT_MEMORY_INDEX_LINE_CAP && lines >= countBotMemoryLines(before)) {
    return { refused: TIDY_UP_FAILURES.tooLong }
  }
  return { plan }
}

/**
 * The plan's change for MEMORY.md as it is now, inside the memory writer: refused when a line it
 * takes out or files has changed, gone or got a twin since the run read it (a chat's newer
 * correction wins), or when the result is over the cap.
 */
export function tidyUpChangeFor(plan: TidyUpPlan, file: string): BotMemoryChange {
  const live = botMemoryFactKeys(file)
  if (plan.change.removed.some(({ line }) => !live.has(keyOf(line) ?? ''))) {
    throw new TidyUpRefused(TIDY_UP_FAILURES.changed)
  }
  if ([plan.groups, plan.unchanged].some((lines) => lines && !liveGroupsMatch(lines, file))) {
    throw new TidyUpRefused(TIDY_UP_FAILURES.changed)
  }
  const lines = countBotMemoryLines(applyBotMemoryChange(file, plan.change))
  // A change that shortens a file already past the cap still helps.
  if (lines > BOT_MEMORY_INDEX_LINE_CAP && lines > countBotMemoryLines(file)) {
    throw new TidyUpRefused(TIDY_UP_FAILURES.tooLong)
  }
  return plan.change
}

/** Each memory/ file the change writes, by name, with the lines it gets: a line MEMORY.md loses
 *  goes to its topic or, marked moved or replaced, to the archive. */
export function tidyUpFileLines(
  plan: TidyUpPlan,
  removed: BotMemoryChange['removed'],
  today: string
): Map<string, string[]> {
  const files = new Map(plan.topics)
  // A filed line's other copies (another date, another mark) aren't in its topic: archive them.
  const inTopics = new Set([...plan.topics.values()].flat().map((line) => line.trimEnd()))
  const archived = removed.flatMap(({ line }) => {
    const key = keyOf(line)
    if (key === null || (plan.filed.has(key) && inTopics.has(line.trimEnd()))) {
      return []
    }
    if (plan.merged?.has(key)) {
      return [`${line.trimEnd()} \u00b7 merged ${today}`]
    }
    const retired = plan.retired?.get(key)
    if (retired) {
      return [`${line.trimEnd()} \u00b7 retired (${retired}) ${today}`]
    }
    if (!plan.replaced.has(key)) {
      return [`${line.trimEnd()} · moved ${today}`]
    }
    const { date, text } = botMemoryLineFact(line)
    const at = line.indexOf(text, date ? line.indexOf(date) + date.length : 0)
    const rest = line.slice(at + text.length).trimEnd()
    return [`${line.slice(0, at)}~~${text}~~${rest} · replaced ${today}`]
  })
  if (archived.length > 0) {
    files.set(TIDY_UP_ARCHIVE, archived)
  }
  return files
}

/** A memory/ file with `lines` added, each once; null when it has them all already. */
export function tidyUpFileText(name: string, text: string | null, lines: string[]): string | null {
  const have = new Set((text ?? '').split(/\r?\n/).map((line) => line.trim()))
  const adding = lines.filter(
    (line, at) => !have.has(line.trim()) && !(at === 0 && text !== null && line.startsWith('# '))
  )
  if (adding.length === 0) {
    return null
  }
  const heading = adding[0].startsWith('# ')
    ? ''
    : `# ${name === TIDY_UP_ARCHIVE ? 'Archive' : name}\n`
  const start = text === null ? heading : `${text.trimEnd()}\n`
  return `${start}${adding.join('\n')}\n`
}

const POINTER = /memory\/[a-z0-9-]+\.md/

/** What a tidy-up changed, for its summary: `made` is what MEMORY.md took, `written` the
 *  lines each memory/ file took. */
export function tidyUpSummaryOf(
  plan: TidyUpPlan,
  made: BotMemoryChange,
  written: ReadonlyMap<string, number>
): Pick<BotTidyUpSummary, 'learned' | 'replaced' | 'filed' | 'moved' | 'merged'> {
  // Each fact counts once, however many lines stated it.
  const facts = mergeBotMemoryChanges(made, { added: [], removed: [] }).removed
  const removed = facts.flatMap(({ line }) => {
    const key = keyOf(line)
    return key === null ? [] : [{ key, line }]
  })
  return {
    learned: made.added.flatMap(({ line }) => {
      const learned = plan.learned ? plan.learned.has(keyOf(line) ?? '') : !POINTER.test(line)
      return learned ? [botMemoryLineFact(line).text] : []
    }),
    replaced: removed.flatMap(({ key, line }) =>
      plan.replaced.has(key) ? [botMemoryLineFact(line).text] : []
    ),
    // Lines MEMORY.md really gave up to each topic, also when the topic already had them.
    filed: [...plan.topics].flatMap(([topic, lines]) => {
      const gone = [...keysOf(lines)].filter((key) => removed.some((line) => line.key === key))
      const count = Math.max(written.get(topic) ?? 0, gone.length)
      return count > 0 ? [{ topic, count }] : []
    }),
    moved: removed.filter(
      ({ key }) => !plan.filed.has(key) && !plan.replaced.has(key) && !plan.merged?.has(key)
    ).length,
    merged: plan.merges ?? 0
  }
}
