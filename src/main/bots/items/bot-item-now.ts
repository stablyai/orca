import {
  botItemGitHubRef,
  botItemLinkRows,
  type BotItemGitHubRow
} from '#shared/bots/items/bot-item-link-rows'
import {
  isBotItemLive,
  isBotItemSnoozed,
  type BotItem,
  type BotItemNow
} from '#shared/bots/items/bot-items'

/** How old a pull request's read may be to still be said as now. */
const READ_FRESH_MS = 5 * 60_000

/** Which pull request an In progress item waits for. A running worker's chip says enough alone, and an
 *  old read or a draft says nothing. */
export function botItemNow(item: BotItem, now = Date.now()): BotItemNow | undefined {
  if (item.status !== 'working' || isBotItemSnoozed(item, now) || isBotItemLive(item)) {
    return undefined
  }
  const open = botItemLinkRows(item.links).filter(
    (row): row is BotItemGitHubRow =>
      row.kind === 'github' &&
      row.type === 'pr' &&
      row.state === 'open' &&
      row.checkedAt !== null &&
      now - row.checkedAt < READ_FRESH_MS
  )
  const kindOf = ({ checks }: BotItemGitHubRow): BotItemNow['kind'] =>
    checks === 'pending' ? 'checks' : checks === 'failure' ? 'checks-failed' : 'not-merged'
  for (const kind of ['checks', 'checks-failed', 'not-merged'] as const) {
    const row = open.findLast((pr) => kindOf(pr) === kind)
    if (row) {
      return { kind, pr: botItemGitHubRef(row) }
    }
  }
  return undefined
}
