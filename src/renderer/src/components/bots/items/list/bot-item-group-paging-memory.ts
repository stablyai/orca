// How far each Items group is open, per panel (a bot's or a group's) until Orca restarts: opening an item
// or another chat unmounts the list.
import { BOT_ITEM_GROUP_ROWS, type BotItemGroupId } from '#shared/bots/bot-item-groups'

const shownByPanel = new Map<string, Map<BotItemGroupId, number>>()

export function rememberedBotItemGroupRows(panelKey: string, id: BotItemGroupId): number {
  return shownByPanel.get(panelKey)?.get(id) ?? BOT_ITEM_GROUP_ROWS
}

export function rememberBotItemGroupRows(
  panelKey: string,
  id: BotItemGroupId,
  shown: number
): void {
  const groups = shownByPanel.get(panelKey) ?? new Map<BotItemGroupId, number>()
  shownByPanel.set(panelKey, groups.set(id, shown))
}

/** `liveKeys`: the sidebar keys (`botSidebarEntryKey`) of the bots and groups still listed. */
export function pruneBotItemGroupRows(liveKeys: ReadonlySet<string>): void {
  for (const key of shownByPanel.keys()) {
    if (!liveKeys.has(key)) {
      shownByPanel.delete(key)
    }
  }
}
