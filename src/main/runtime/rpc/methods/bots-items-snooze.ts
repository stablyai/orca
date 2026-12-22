// `bots.items.snooze`: a bot snoozing its own item from its chat; the owner's panel has its own method.
import { BotItemsSnooze } from '../../../../shared/rpc-contract/bots-items-params'
import { defineMethod } from '../core'
import { resolveItem, writeResult, writerOf } from './bots-items-write-support'

export const BOT_ITEM_SNOOZE_METHOD = defineMethod({
  name: 'bots.items.snooze',
  permission: 'workspace',
  share: 'not-shared',
  params: BotItemsSnooze,
  handler: async (params, context) => {
    const writer = writerOf(params, context)
    const store = context.runtime.botItems.store()
    const item = await resolveItem(store, params.item)
    const outcome = await store.snooze(item.uid, params.until, writer.actor, params.expectedVersion)
    return writeResult(context, outcome, writer)
  }
})
