import { startOfLocalDay } from '../../../../../shared/automations/scheduling/automation-cron-occurrence'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import type { BrowserAddressBarSuggestion } from '../assemble-chrome/address-bar/browser-address-bar-suggestions'

export type BrowserHistoryClearRange = 'hour' | 'today' | 'all'

export type BrowserHistoryDay = {
  /** Local midnight of the day, which also orders the groups. */
  startsAt: number
  rows: BrowserAddressBarSuggestion[]
}

/** The cmdk value for a row: unique across pages and documents. */
export function browserHistoryRowKey(row: BrowserAddressBarSuggestion): string {
  return row.docLocation
    ? `doc:${row.docLocation.worktreeId}:${row.docLocation.filePath}`
    : `url:${row.normalizedUrl ?? row.url}`
}

export function filterBrowserHistoryRows(
  recents: readonly BrowserAddressBarSuggestion[],
  query: string
): BrowserAddressBarSuggestion[] {
  const words = foldSearchText(query)
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => toComposedSearchQuery(word))
  if (words.length === 0) {
    return [...recents]
  }
  return recents.filter((row) => {
    const text = foldSearchText(`${row.title}\n${row.subtitle}`)
    return words.every((word) => includesComposedSearchText(text, word))
  })
}

/** Groups rows already sorted newest first by the local day of their last visit. */
export function groupBrowserHistoryRowsByDay(
  rows: readonly BrowserAddressBarSuggestion[]
): BrowserHistoryDay[] {
  const days: BrowserHistoryDay[] = []
  for (const row of rows) {
    const startsAt = startOfLocalDay(row.lastVisitedAt)
    const day = days.at(-1)
    if (day?.startsAt === startsAt) {
      day.rows.push(row)
    } else {
      days.push({ startsAt, rows: [row] })
    }
  }
  return days
}

/** The earliest visit a clear removes; undefined clears everything. */
export function browserHistoryClearSince(
  range: BrowserHistoryClearRange,
  now = Date.now()
): number | undefined {
  if (range === 'hour') {
    return now - 60 * 60 * 1000
  }
  return range === 'today' ? startOfLocalDay(now) : undefined
}
