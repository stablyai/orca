// The Automations list's search, with the Bots list's matching: a row matches by its name, the
// line under it, its agent and the start of its prompt, as one text so words may span them.
import {
  botPurposeSnippet,
  indexText,
  matchIndexed,
  parseBotSearchQuery,
  type BotSearchRange,
  type IndexedText
} from '../../../src/shared/bots/sidebar/bot-sidebar-search'

// As much of a prompt as desktop's list searches.
const PROMPT_SEARCHED = 2048
// A huge paste would cost every row on every keystroke.
const QUERY_MAX = 256

export type AutomationSearchFields = {
  name: string
  subtitle: string
  agent: string
  prompt: string
}

export type AutomationSearchIndex<R> = {
  row: R
  fields: AutomationSearchFields
  text: IndexedText
}[]

export type AutomationSearchMatch<R> = {
  row: R
  fields: AutomationSearchFields
  nameRanges: BotSearchRange[]
  subtitleRanges: BotSearchRange[]
  /** The prompt from shortly before its first match, set when nothing the row shows matched. */
  promptSnippet: { text: string; ranges: BotSearchRange[] } | null
}

/** Built when the rows or their lines change, so a keystroke only scans pre-folded text. */
export function buildAutomationSearchIndex<R>(
  rows: readonly R[],
  fieldsOf: (row: R) => AutomationSearchFields
): AutomationSearchIndex<R> {
  return rows.map((row) => {
    const read = fieldsOf(row)
    const fields = { ...read, prompt: read.prompt.slice(0, PROMPT_SEARCHED) }
    const joined = [fields.name, fields.subtitle, fields.agent, fields.prompt].join('\n')
    return { row, fields, text: indexText(joined) }
  })
}

/** The matching rows in list order; every row, unmarked, for a query with nothing to match. */
export function searchAutomations<R>(
  index: AutomationSearchIndex<R>,
  query: string
): AutomationSearchMatch<R>[] {
  const parsed = parseBotSearchQuery(query.slice(0, QUERY_MAX))
  if (!parsed) {
    return index.map(({ row, fields }) => ({
      row,
      fields,
      nameRanges: [],
      subtitleRanges: [],
      promptSnippet: null
    }))
  }
  const matches: AutomationSearchMatch<R>[] = []
  for (const { row, fields, text } of index) {
    const ranges = matchIndexed(text, parsed)
    if (!ranges) {
      continue
    }
    const within = (at: number, length: number) =>
      ranges
        .filter((range) => range.end > at && range.start < at + length)
        .map((range) => ({
          start: Math.max(range.start, at) - at,
          end: Math.min(range.end, at + length) - at
        }))
    const subtitleAt = fields.name.length + 1
    const nameRanges = within(0, fields.name.length)
    const subtitleRanges = within(subtitleAt, fields.subtitle.length)
    const promptRanges =
      nameRanges.length > 0 || subtitleRanges.length > 0
        ? []
        : within(
            subtitleAt + fields.subtitle.length + fields.agent.length + 2,
            fields.prompt.length
          )
    matches.push({
      row,
      fields,
      nameRanges,
      subtitleRanges,
      promptSnippet:
        promptRanges.length > 0
          ? // One line: the prompt's line breaks become spaces, keeping every offset.
            botPurposeSnippet(fields.prompt.replace(/\s/g, ' '), promptRanges)
          : null
    })
  }
  return matches
}
