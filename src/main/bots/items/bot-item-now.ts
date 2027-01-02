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

/** Which pull request an In progress item waits for. A running worker's chip says enough alone. */
export function botItemNow(item: BotItem, now = Date.now()): BotItemNow | undefined {
  if (item.status !== 'working' || isBotItemSnoozed(item, now) || isBotItemLive(item)) {
    return undefined
  }
  const open = botItemLinkRows(item.links).filter(
    (row): row is BotItemGitHubRow =>
      row.kind === 'github' && row.type === 'pr' && row.state === 'open'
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
