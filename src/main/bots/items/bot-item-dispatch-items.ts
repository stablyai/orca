// The item number and title a bot's worker rows show, by the Dispatch an item links.
import type { BotWorkspaceItem } from '#shared/bots/chat-tree/bot-chat-tree'
import type { TrackedBotItems } from './bot-item-dispatch-link-refs'

export async function readBotItemsOfDispatches(
  { remote, linkedDispatches }: TrackedBotItems,
  botId: string,
  dispatchIds: readonly string[]
): Promise<Map<string, BotWorkspaceItem>> {
  const linked = await linkedDispatches()
  const links = await remote.linksTo(
    'dispatch',
    dispatchIds.filter((id) => linked.has(id))
  )
  if (links.length === 0) {
    return new Map()
  }
  const { items } = await remote.viewRows([...new Set(links.map((link) => link.itemUid))])
  const owned = new Map(
    items.flatMap((item) => (item.ownerBotId === botId ? [[item.uid, item] as const] : []))
  )
  return new Map(
    links.flatMap((link) => {
      const item = owned.get(link.itemUid)
      return item ? [[link.ref, { number: item.number, title: item.title }] as const] : []
    })
  )
}
