// The Reorder sheet's rows: pure, so its order can be checked against the desktop's Manual list.
import { sortBotsBySidebarOrder, type BotHomeOwner } from '../../../src/shared/bots/bot-homes'
import type { ListedHostBots } from './host-bot-listing'
import { mobileBotAvatarSource, mobileBotGroupFaces } from './host-bot-row-facts'

export type BotsReorderEntry = Pick<BotHomeOwner, 'sidebarOrder' | 'createdAt'> & {
  key: string
  id: string
  name: string
  kind: 'bot' | 'group'
  pinned: boolean
  faces: { id: string; avatar: ReturnType<typeof mobileBotAvatarSource> }[]
}

/** The listing's bots and groups in their saved order, pinned ones first, as the Bots section
 *  lists them in Manual. */
export function botsReorderEntries(
  listing: Pick<ListedHostBots, 'bots' | 'groups'>
): BotsReorderEntry[] {
  const saved = sortBotsBySidebarOrder<BotsReorderEntry>([
    ...listing.bots.map((bot) => ({
      ...bot,
      key: `bot:${bot.id}`,
      kind: 'bot' as const,
      pinned: bot.pinnedAt !== undefined,
      faces: [{ id: bot.id, avatar: mobileBotAvatarSource(bot) }]
    })),
    ...(listing.groups ?? []).map((group) => ({
      ...group,
      key: `group:${group.id}`,
      kind: 'group' as const,
      pinned: group.pinnedAt !== undefined,
      faces: mobileBotGroupFaces(group, listing.bots)
    }))
  ])
  return pinnedFirst(saved)
}

export function pinnedFirst(entries: readonly BotsReorderEntry[]): BotsReorderEntry[] {
  return [...entries.filter((entry) => entry.pinned), ...entries.filter((entry) => !entry.pinned)]
}
