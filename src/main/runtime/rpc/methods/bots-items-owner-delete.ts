// `bots.items.owner.delete`: permanently removes closed items for the owner; refused for agents and teammates.
import { BotItemsOwnerDelete } from '../../../../shared/rpc-contract/bots-items-params'
import { defineMethod } from '../core'
import { assertItemsOfBot, ownerActor } from './bots-items-owner-person'
import { resolveItem } from './bots-items-write-support'

export const BOT_ITEM_OWNER_DELETE_METHOD = defineMethod({
  name: 'bots.items.owner.delete',
  permission: 'workspace',
  share: 'not-shared',
  params: BotItemsOwnerDelete,
  handler: async (params, context) => {
    ownerActor(context)
    const { botItems } = context.runtime
    const store = botItems.store()
    const items = await Promise.all(params.items.map((ref) => resolveItem(store, ref)))
    assertItemsOfBot(params.botId, items)
    const result = await store.ownerDelete(
      items.map((item) => item.uid),
      params.botId
    )
    botItems.changed(result.deleted)
    return { deleted: result.deleted.map((entry) => entry.uid) }
  }
})
