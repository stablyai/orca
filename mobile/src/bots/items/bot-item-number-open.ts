import { botItemPanel } from '../../../../src/shared/bots/bot-item-number-panel'
import type { Translate } from '../../i18n/mobile-i18n'
import { getUiIntlLocale } from '../../i18n/ui-intl-locale'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { botItemLinkMissingLine, botLinkUnreachableLine } from '../links/bot-link-copy'
import { readBotItem } from './bot-item-operations'

/** Where an item link opens: the item's uid on the panel botItemPanel picks (`opensFirst`: another
 *  bot's page), or the line that says why it can't. */
export type BotItemNumberTarget<H, B> =
  | { kind: 'open'; uid: string; panel: H | B; opensFirst: B | null }
  | { kind: 'failed'; line: string }

/**
 * An agent's link to its tracked work (`item:<n>`), read on `client`'s computer as desktop's
 * openBotItemNumber reads it. Item numbers are unique per computer, so no bot is named. An item
 * whose owner that computer doesn't list says it isn't there, as on desktop. `hostBots` is read
 * once the answer lands, so a list that loaded meanwhile counts.
 */
export async function readBotItemNumberTarget<H extends { id: string }, B extends { id: string }>(
  client: RpcClient,
  number: number,
  home: H,
  hostBots: () => readonly B[],
  t: Translate
): Promise<BotItemNumberTarget<H, B>> {
  const read = await readBotItem(client, String(number), { newest: true })
  if (read.kind !== 'read') {
    // Only the computer's answer that it has no such item says so; anything else is reach.
    return {
      kind: 'failed',
      line: read.notFound
        ? botItemLinkMissingLine(t)
        : botLinkUnreachableLine(t, [], getUiIntlLocale())
    }
  }
  const { uid, owner } = read.value.item
  const target = botItemPanel({ bot: home, group: false }, owner.botId, hostBots())
  return target
    ? { kind: 'open', uid, ...target }
    : { kind: 'failed', line: botItemLinkMissingLine(t) }
}
