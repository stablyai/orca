// `bots.items.owner.edit`: the owner renames an item from the panel. The bot's own rename stays
// `bots.items.set`, which a bot chat calls.
import { botItemEventId } from '../../../../shared/bots/items/bot-items'
import { BotItemsOwnerEdit } from '../../../../shared/rpc-contract/bots-items-params'
import { defineMethod } from '../core'
import { SHARE_BY_BOT } from '../../../../shared/bots/sharing/bot-share-rpc-methods'
import { assertItemsOfBot, ownerActor } from './bots-items-owner-person'
import { resolveItem } from './bots-items-write-support'

export const BOT_ITEM_OWNER_EDIT_METHOD = defineMethod({
  name: 'bots.items.owner.edit',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  params: BotItemsOwnerEdit,
  handler: async (params, context) => {
    const actor = ownerActor(context)
    const { botItems } = context.runtime
    const store = botItems.store()
    const item = await resolveItem(store, params.item)
    assertItemsOfBot(params.botId, [item])
    const result = await store.ownerEdit(item.uid, params.title, actor, params.expectedVersion)
    botItems.changed([item])
    void botItems
      .sendOwedMail()
      .catch((error: unknown) => console.warn('[bots] items: mailing a rename failed', error))
    return {
      eventId: result.eventId === null ? null : botItemEventId(result.eventId),
      ...(result.unchanged ? { unchanged: true } : {})
    }
  }
})
