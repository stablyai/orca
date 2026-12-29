// `bots.items.owner.edit`: the owner renames an item; closed items included.
import { botItemEventId } from '../../../../../../shared/bots/items/bot-items'
import { BotItemsOwnerEdit } from '../../../../../../shared/rpc-contract/bots-items-params'
import { defineMethod } from '../../../core'
import { SHARE_BY_BOT } from '../../../../../../shared/bots/sharing/bot-share-rpc-methods'
import { assertItemsOfBot, ownerActor } from './owner-person'
import { resolveItem } from './write-support'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

export const BOT_ITEM_OWNER_EDIT_METHOD = defineMethod({
  name: 'bots.items.owner.edit',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: BotItemsOwnerEdit,
  handler: async (params, context) => {
    const actor = ownerActor(context)
    const { botItems } = context.runtime.parts.bots
    const item = await resolveItem(botItems.store(), params.item)
    assertItemsOfBot(params.botId, [item])
    const result = await botItems.store().ownerEdit(
      item.uid,
      {
        title: params.title,
        expectedOwnerBotId: item.ownerBotId,
        ...(params.expectedVersion !== undefined ? { expectedVersion: params.expectedVersion } : {})
      },
      actor
    )
    if (result.eventId !== null) {
      botItems.changed([item])
      // The rename is committed and its mail owed: the reply never waits on the chat taking it.
      void botItems
        .sendOwedMail()
        .catch((error: unknown) => console.warn('[bots] items: mailing a rename failed', error))
    }
    return {
      uid: result.uid,
      eventId: result.eventId === null ? null : botItemEventId(result.eventId),
      unchanged: result.unchanged === true
    }
  }
})
