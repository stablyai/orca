import { getUsageBarState, type ProviderKey } from '../../accounts/usage/usage-selectors'
import type { HomeUsageCard } from './home-usage-cards'

// Product names, shown as is in every language.
export const USAGE_PROVIDER_TITLES: Record<ProviderKey, string> = {
  claude: 'Claude Code',
  codex: 'Codex'
}

/** Most people keep 1-3 logins per agent, so the tab shows that many before "Show all". */
export const HOME_USAGE_VISIBLE_ROWS = 3

export type UsageWindowKey = 'session' | 'weekly'
export type UsageAccountSort = '5h' | '7d' | 'name'

/** One window of a row: its used percent, a spinner while the first read is out, or a dash with no reading. */
export type UsageWindowCell =
  | { kind: 'value'; usedPercent: number }
  | { kind: 'loading' }
  | { kind: 'missing' }

export function usageWindowCell(card: HomeUsageCard, key: UsageWindowKey): UsageWindowCell {
  // An unmetered System default has reported no quota, so neither window has anything to draw.
  if (!card.metered) {
    return { kind: 'missing' }
  }
  const bar = getUsageBarState(card.limits, card.limits?.[key] ?? null, card.fetching)
  if (bar.usedPercent != null) {
    return { kind: 'value', usedPercent: bar.usedPercent }
  }
  return bar.loading ? { kind: 'loading' } : { kind: 'missing' }
}

function usedPercent(card: HomeUsageCard, key: UsageWindowKey): number | null {
  const cell = usageWindowCell(card, key)
  return cell.kind === 'value' ? cell.usedPercent : null
}

/** No reading in either window and none on the way: listed last, under "No usage". */
export function hasNoUsage(card: HomeUsageCard): boolean {
  return (
    usageWindowCell(card, 'session').kind === 'missing' &&
    usageWindowCell(card, 'weekly').kind === 'missing'
  )
}

// Highest first; a window with no reading sorts after every reading.
function compareUsed(left: HomeUsageCard, right: HomeUsageCard, key: UsageWindowKey): number {
  return (usedPercent(right, key) ?? -1) - (usedPercent(left, key) ?? -1)
}

/**
 * The active login first, then by the chosen column. Usage sorts put accounts without any reading last and
 * break ties on the other window, then the name, so the order never depends on the host's list order.
 */
export function sortUsageCards(
  cards: readonly HomeUsageCard[],
  sort: UsageAccountSort,
  labelOf: (card: HomeUsageCard) => string
): HomeUsageCard[] {
  const byName = (left: HomeUsageCard, right: HomeUsageCard) =>
    labelOf(left).localeCompare(labelOf(right), undefined, { sensitivity: 'base' })
  return [...cards].sort((left, right) => {
    const active = Number(right.active) - Number(left.active)
    if (active !== 0 || sort === 'name') {
      return active || byName(left, right)
    }
    const idle = Number(hasNoUsage(left)) - Number(hasNoUsage(right))
    const [first, second]: UsageWindowKey[] =
      sort === '5h' ? ['session', 'weekly'] : ['weekly', 'session']
    return (
      idle ||
      compareUsed(left, right, first) ||
      compareUsed(left, right, second) ||
      byName(left, right)
    )
  })
}

/** The tab's rows: every login up to three; past that the active one and the busiest by 5h, then "Show all". */
export function selectVisibleUsageCards(
  cards: readonly HomeUsageCard[],
  labelOf: (card: HomeUsageCard) => string
): { visible: HomeUsageCard[]; hasMore: boolean } {
  const sorted = sortUsageCards(cards, '5h', labelOf)
  if (sorted.length <= HOME_USAGE_VISIBLE_ROWS) {
    return { visible: sorted, hasMore: false }
  }
  return { visible: sorted.slice(0, HOME_USAGE_VISIBLE_ROWS), hasMore: true }
}

/** Case-insensitive match on the shown name and the email under it. */
export function filterUsageCards(
  cards: readonly HomeUsageCard[],
  query: string,
  labelOf: (card: HomeUsageCard) => string
): HomeUsageCard[] {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) {
    return [...cards]
  }
  return cards.filter((card) =>
    [labelOf(card), card.email, card.displayName].some((text) =>
      text?.toLocaleLowerCase().includes(needle)
    )
  )
}

/** The Show all page's two groups, each keeping the order it was given. */
export function splitUsageCards(cards: readonly HomeUsageCard[]): {
  inUse: HomeUsageCard[]
  noUsage: HomeUsageCard[]
} {
  const inUse: HomeUsageCard[] = []
  const noUsage: HomeUsageCard[] = []
  for (const card of cards) {
    if (hasNoUsage(card)) {
      noUsage.push(card)
    } else {
      inUse.push(card)
    }
  }
  return { inUse, noUsage }
}
