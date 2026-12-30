// Compact active-worker badge model and row-link memo comparator for Home panel Bot Item rows.
import type { Translate } from '@/i18n/use-translate'
import type { BotItem } from '#shared/bots/items/bot-items'
import { botItemActiveWorkerCount } from '#shared/bots/items/bot-item-active-workers'
import { structuralValuesEqual } from '#shared/collections/structural-value-equality'
import { botItemWaitingAutomation } from './bot-item-waiting-card'

export type BotItemActiveWorkersBadge = {
  readonly count: number
  readonly label: string
}

/** Badge count and localized tooltip/aria-label for an open item; null when hidden. */
export function botItemActiveWorkersBadge(
  item: Pick<BotItem, 'status' | 'links'>,
  t: Translate,
  options?: { readonly offline?: boolean }
): BotItemActiveWorkersBadge | null {
  const count = botItemActiveWorkerCount(item, { available: options?.offline !== true })
  if (count <= 0) {
    return null
  }
  const label = t('bots.items.row.activeWorkers', '{{count}} active workers', {
    count,
    defaultValue_one: '{{count}} active worker'
  })
  return { count, label }
}

/** Row-level equality for `BotItem.links`: active worker count on any row, plus active wait on Waiting rows. */
export function botItemRowLinksEqual(
  a: Pick<BotItem, 'status' | 'links'>,
  b: Pick<BotItem, 'status' | 'links'>,
  now: number
): boolean {
  if (botItemActiveWorkerCount(a) !== botItemActiveWorkerCount(b)) {
    return false
  }
  return a.status !== 'waiting' && b.status !== 'waiting'
    ? true
    : structuralValuesEqual(botItemWaitingAutomation(a, now), botItemWaitingAutomation(b, now))
}
