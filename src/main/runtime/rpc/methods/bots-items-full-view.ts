// Whole items as `bots.items.*` answers with them; the owner's lists and detail leave out where each came from.
import type { BotItem } from '../../../../shared/bots/bot-items'
import { withBotItemMadeFacts } from '../../../bots/bot-items-made-facts'
import type { BotItemRecord } from '../../../bots/bot-items-schema'
import type { RpcContext } from '../core'
import { itemsForReader } from './bots-items-teammate-view'
import { botItemsForClient } from './bots-items-waiting-compat'

type FullViewContext = Pick<
  RpcContext,
  'runtime' | 'clientKind' | 'clientCapabilities' | 'callerScope'
>

export async function fullItemViews(
  context: FullViewContext,
  views: readonly BotItem[]
): Promise<BotItem[]> {
  const made = await withBotItemMadeFacts(context.runtime.botItems.store(), views)
  return botItemsForClient(itemsForReader(made, context), context)
}

export async function fullItemView(
  context: FullViewContext,
  record: BotItemRecord
): Promise<BotItem> {
  const [item] = await fullItemViews(context, await context.runtime.botItems.views([record]))
  return item!
}
