import {
  botPurposeSnippet,
  indexBotSearchText,
  matchIndexedBotSearchText,
  type BotSearchQuery,
  type BotSearchRange
} from '../../../../shared/bots/bot-sidebar-search'

export type BotPickCandidate<T> = {
  item: T
  key: string
  name: string
  detail?: string | null
  source?: string
}

export type BotPickMatch<T> = BotPickCandidate<T> & {
  optionId: string
  nameRanges?: BotSearchRange[]
  detailRanges?: BotSearchRange[]
  sourceRanges?: BotSearchRange[]
}

export function indexBotPicks<T>(rows: readonly BotPickMatch<T>[]) {
  return rows.map((row) => ({
    row,
    name: indexBotSearchText(row.name),
    detail: row.detail ? indexBotSearchText(row.detail) : null,
    source: row.source ? indexBotSearchText(row.source) : null
  }))
}

export function matchBotPicks<T>(
  indexed: ReturnType<typeof indexBotPicks<T>>,
  query: BotSearchQuery
): BotPickMatch<T>[] {
  const names: BotPickMatch<T>[] = []
  const details: BotPickMatch<T>[] = []
  const sources: BotPickMatch<T>[] = []
  for (const { row, name, detail, source } of indexed) {
    const nameRanges = matchIndexedBotSearchText(name, query)
    const detailRanges = detail && matchIndexedBotSearchText(detail, query)
    const sourceRanges = source && matchIndexedBotSearchText(source, query)
    const matches = nameRanges ? names : detailRanges ? details : sourceRanges ? sources : null
    if (matches) {
      const snippet =
        detailRanges && row.detail ? botPurposeSnippet(row.detail, detailRanges) : null
      matches.push({
        ...row,
        nameRanges: nameRanges ?? undefined,
        detail: snippet?.text ?? row.detail,
        detailRanges: snippet?.ranges,
        sourceRanges: sourceRanges ?? undefined
      })
    }
  }
  return [...names, ...details, ...sources]
}
