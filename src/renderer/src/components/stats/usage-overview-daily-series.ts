import type { ClaudeUsageDailyPoint } from '../../../../shared/agent-usage/analytics/claude-usage-types'
import type {
  UsageHeatmapDay,
  UsageOverviewDailyPoint,
  UsageOverviewInput,
  UsageOverviewModel
} from './usage-overview-types'

export function getClaudeDailyTotal(entry: ClaudeUsageDailyPoint): number {
  return entry.inputTokens + entry.outputTokens + entry.cacheReadTokens + entry.cacheWriteTokens
}

function getIntensity(totalTokens: number, maxTokens: number): 0 | 1 | 2 | 3 | 4 {
  if (totalTokens <= 0 || maxTokens <= 0) {
    return 0
  }
  const ratio = totalTokens / maxTokens
  if (ratio <= 0.25) {
    return 1
  }
  if (ratio <= 0.5) {
    return 2
  }
  if (ratio <= 0.75) {
    return 3
  }
  return 4
}

export function countActiveDays(days: string[]): number {
  return new Set(days).size
}

function emptyDailyTotals(day: string): Omit<UsageOverviewDailyPoint, 'intensity'> {
  return {
    day,
    totalTokens: 0,
    claudeTokens: 0,
    codexTokens: 0,
    openCodeTokens: 0,
    museTokens: 0,
    mistralVibeTokens: 0
  }
}

export function buildDailyOverview(input: UsageOverviewInput): UsageOverviewDailyPoint[] {
  const byDay = new Map<string, Omit<UsageOverviewDailyPoint, 'intensity'>>()

  for (const entry of input.claude.daily) {
    const current = byDay.get(entry.day) ?? emptyDailyTotals(entry.day)
    const total = getClaudeDailyTotal(entry)
    current.totalTokens += total
    current.claudeTokens += total
    byDay.set(entry.day, current)
  }

  for (const entry of input.codex.daily) {
    const current = byDay.get(entry.day) ?? emptyDailyTotals(entry.day)
    current.totalTokens += entry.totalTokens
    current.codexTokens += entry.totalTokens
    byDay.set(entry.day, current)
  }

  for (const entry of input.opencode.daily) {
    const current = byDay.get(entry.day) ?? emptyDailyTotals(entry.day)
    current.totalTokens += entry.totalTokens
    current.openCodeTokens += entry.totalTokens
    byDay.set(entry.day, current)
  }

  for (const entry of input.muse.daily) {
    const current = byDay.get(entry.day) ?? emptyDailyTotals(entry.day)
    current.totalTokens += entry.totalTokens
    current.museTokens += entry.totalTokens
    byDay.set(entry.day, current)
  }

  for (const entry of input.mistralVibe?.daily ?? []) {
    const current = byDay.get(entry.day) ?? emptyDailyTotals(entry.day)
    current.totalTokens += entry.totalTokens
    current.mistralVibeTokens = (current.mistralVibeTokens ?? 0) + entry.totalTokens
    byDay.set(entry.day, current)
  }

  let maxTokens = 0
  // Iterate large histories instead of exceeding V8’s Math.max spread-argument limit.
  for (const entry of byDay.values()) {
    maxTokens = Math.max(maxTokens, entry.totalTokens)
  }
  return [...byDay.values()]
    .sort((left, right) => left.day.localeCompare(right.day))
    .map((entry) => ({
      ...entry,
      intensity: getIntensity(entry.totalTokens, maxTokens)
    }))
}

function formatLocalDay(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const HEATMAP_DAY_COUNT = 42

export function getLoadedUsageRanges(
  input: UsageOverviewInput
): UsageOverviewModel['loadedRanges'] {
  // The summary belongs to the loaded snapshot, even while a new range is being fetched.
  return Object.values(input).flatMap(({ scanState, summary, daily }) => {
    if (!scanState?.enabled || !summary) {
      return []
    }
    // Older hosts prove coverage only from their first recorded day onward.
    return [
      {
        range: summary.range,
        rangeStartDay:
          ('rangeStartDay' in summary ? summary.rangeStartDay : undefined) ?? daily[0]?.day
      }
    ]
  })
}

export function getRecentUsageDays(
  { daily, loadedRanges }: Pick<UsageOverviewModel, 'daily' | 'loadedRanges'>,
  anchorDate = new Date()
): UsageHeatmapDay[] {
  const byDay = new Map(daily.map((entry) => [entry.day, entry]))
  const end = new Date(anchorDate)
  end.setHours(0, 0, 0, 0)

  const result: UsageHeatmapDay[] = []
  for (let offset = HEATMAP_DAY_COUNT - 1; offset >= 0; offset--) {
    const date = new Date(end)
    date.setDate(end.getDate() - offset)
    const day = formatLocalDay(date)
    const loaded = loadedRanges.some(
      ({ rangeStartDay, range }) =>
        range === 'all' || (rangeStartDay != null && day >= rangeStartDay)
    )
    result.push(
      byDay.get(day) ??
        (loaded ? { ...emptyDailyTotals(day), intensity: 0 } : { day, totalTokens: null })
    )
  }
  return result
}
