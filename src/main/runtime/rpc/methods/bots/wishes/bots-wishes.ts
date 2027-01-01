// Wishes for a bot's soul or memory, for its owner and its team's admins; to anybody else there are none.
import {
  BotWishesAsk,
  BotWishesDecide,
  BotWishesList,
  BotWishesSay,
  BotWishesShow
} from '#shared/rpc-contract/bots-wishes-params'
import { SHARE_BY_BOT } from '#shared/bots/sharing/bot-share-rpc-methods'
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import { defineMethod, type RpcContext } from '../../../core'
import { ownerActor } from '../items/owner-person'
import { askForBotChange } from './ask-for-bot-change'

const FOR_DECIDERS = {
  permission: 'workspace',
  share: SHARE_BY_BOT,
  callers: {
    phone: 'execution-host',
    teammate: { class: 'scoped', hostWindow: 'none', member: false }
  }
} as const

/** The caller as one who decides this bot's wishes; `mayDecide` is asked anew each time. */
function deciderOf(context: RpcContext, botId: string) {
  const { person } = ownerActor(context)
  const { shareRoles } = context.runtime.parts.bots.records
  return {
    by: person?.name ?? null,
    mayDecide: () => !person || shareRoles.isTeamAdmin({ botId, accountId: person.accountId })
  }
}

/** What `read` found, unless the caller may not see it, or no longer once it was read. */
async function forDecider<T>(
  context: RpcContext,
  botId: string,
  read: () => Promise<T>
): Promise<T> {
  const { mayDecide } = deciderOf(context, botId)
  const found = mayDecide() ? { value: await read() } : null
  if (!found || !mayDecide()) {
    throw new BotItemError('not_found', 'Only the bot’s owner or a team admin sees this.')
  }
  return found.value
}

export const BOT_WISH_METHODS = [
  defineMethod({
    name: 'bots.wishes.list',
    ...FOR_DECIDERS,
    params: BotWishesList,
    handler: ({ botId }, context) =>
      forDecider(context, botId, () => context.runtime.parts.bots.botWishes.list(botId))
  }),
  defineMethod({
    name: 'bots.wishes.soulHistory',
    ...FOR_DECIDERS,
    params: BotWishesList,
    handler: async ({ botId }, context) => ({
      rows: await forDecider(context, botId, () =>
        context.runtime.parts.bots.botWishes.soulHistory(botId)
      )
    })
  }),
  defineMethod({
    name: 'bots.wishes.show',
    ...FOR_DECIDERS,
    params: BotWishesShow,
    handler: ({ botId, id }, context) =>
      forDecider(context, botId, () => context.runtime.parts.bots.botWishes.show(botId, id))
  }),
  defineMethod({
    name: 'bots.wishes.decide',
    ...FOR_DECIDERS,
    params: BotWishesDecide,
    handler: async (params, context) => {
      const decider = deciderOf(context, params.botId)
      await context.runtime.parts.bots.botWishes.decide({ ...params, ...decider })
      return {}
    }
  }),
  defineMethod({
    name: 'bots.wishes.say',
    ...FOR_DECIDERS,
    params: BotWishesSay,
    handler: async (params, context) => {
      const decider = deciderOf(context, params.botId)
      await context.runtime.parts.bots.botWishes.say({ ...params, ...decider })
      return {}
    }
  }),
  defineMethod({
    // A bot's own `orca bot change`.
    name: 'bots.wishes.ask',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotWishesAsk,
    handler: askForBotChange
  })
]
