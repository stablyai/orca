import { botItemPanel } from '#shared/bots/items/bot-item-number-panel'
import type { Translate } from '../../i18n/mobile-i18n'
import { getUiIntlLocale } from '../../i18n/ui-intl-locale'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { botItemLinkMissingLine, botLinkUnreachableLine } from '../links/bot-link-copy'
import { botItemAskCardKey } from './bot-item-ask-card-drafts'
import { readBotItem } from './bot-item-operations'
import { seedPhoneBotItemView } from './use-phone-bot-item-view'

/** Where an item link opens: the item's uid on the panel botItemPanel picks (`opensFirst`: another
 *  bot's page), or the line that says why it can't. `seed`, called as it opens, hands the item page
 *  what was just read. */
type BotItemNumberTarget<H, B> =
  | { kind: 'open'; uid: string; panel: H | B; opensFirst: B | null; seed: () => void }
  | { kind: 'failed'; line: string }

/**
 * An agent's link to its tracked work (`item:<n>`), read on `client`'s computer as desktop's
 * openBotItemNumber reads it. Item numbers are unique per computer, but the chat's bot may have
 * written one on another, before it moved, so that bot is named. An item whose owner that computer
 * doesn't list says it isn't there, as on desktop. `hostBots` is read once the answer lands, so a
 * list that loaded meanwhile counts.
 */
export async function readBotItemNumberTarget<H extends { id: string }, B extends { id: string }>(
  client: RpcClient,
  hostKey: string,
  number: number,
  home: H,
  hostBots: () => readonly B[],
  t: Translate
): Promise<BotItemNumberTarget<H, B>> {
  const read = await readBotItem(client, String(number), { newest: true, saidBy: home.id })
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
  const target = botItemPanel({ bot: home, memberIds: null }, owner.botId, hostBots())
  if (!target) {
    return { kind: 'failed', line: botItemLinkMissingLine(t) }
  }
  const seed = (): void =>
    seedPhoneBotItemView(botItemAskCardKey(hostKey, owner.botId, uid), read.value)
  return { kind: 'open', uid, ...target, seed }
}
