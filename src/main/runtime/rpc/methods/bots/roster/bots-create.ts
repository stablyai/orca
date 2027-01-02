// `bots.create`: the owner's New bot, in Orca (desktop or phone). A bot only proposes one
// (`bots.createOffer`); creating from its card records the new bot against that card.
import type { Bot } from '../../../../../../shared/bot-types'
import { BotCreate, type BotCreateParams } from '../../../../../../shared/rpc-contract/bots-params'
import { botFirstKickoff } from '../../../../../../shared/bots/create/bot-import'
import { botMadeForWorkspacesKickoff } from '../../../../../../shared/bots/workspaces/bot-made-for-workspaces'
import { runtimeBotChats } from '../../../../../bots/chats/bot-chat-session'
import { changedBotAnswer } from '../../../../../bots/team-share/bot-share-scoped-view'
import { ownerOnly } from '../access/caller-gates'
import { createBotFromShare } from '../../../../../bots/sharing/bot-share-create'
import {
  botTemplateCreation,
  createBotFromTemplate
} from '../../../../../bots/create/bot-template-create'
import { botShareCreateDeps } from '../sharing/share-create-deps'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { rememberClientWrite } from '../../client-writes/client-write-answers'

export const BOT_CREATE_METHOD = defineMethod({
  name: 'bots.create',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'execution-host', teammate: 'refused' },
  params: BotCreate,
  handler: ({ clientWriteId, ...params }, context) =>
    rememberClientWrite('bots.create', clientWriteId, context, () =>
      createOwnerBot(params, context)
    )
})

async function createOwnerBot(
  {
    handOff,
    takingOver,
    fromOffer,
    fromShare,
    fromTemplate,
    ...params
  }: Omit<BotCreateParams, 'clientWriteId'>,
  context: RpcContext
): Promise<{ bot: Bot }> {
  const { runtime } = context
  runtime.parts.bots.records.assertEnabled()
  // A bot proposes new bots (`bot create --offer`); only its owner creates one, in Orca.
  ownerOnly(
    context,
    'A bot can’t create a bot. Propose one with `orca bot create --offer`; your owner creates it from the card.'
  )
  let bot: Bot
  if (params.projectOwned) {
    if (!params.projectId?.trim()) {
      throw new InvalidArgumentError('A project bot must be bound to a project.')
    }
    if (fromShare || fromTemplate || fromOffer || handOff || params.importFrom) {
      throw new InvalidArgumentError(
        'A project bot cannot be created from a share, template, offer, handoff, or import.'
      )
    }
    const made = await runtime.parts.bots.records.createOrReuseProjectBot(params)
    if (made.existing) {
      return { bot: made.bot }
    }
    bot = made.bot
  } else if (fromShare) {
    bot = await createBotFromShare(botShareCreateDeps(runtime), { ...params, fromShare })
  } else if (fromOffer) {
    if (!runtime.parts.bots.records.list().some((entry) => entry.id === fromOffer.botId)) {
      throw new InvalidArgumentError('The bot that proposed this bot is gone.')
    }
    // A template offer is still made once per card, its package installed in that same step.
    const template = fromTemplate
      ? botTemplateCreation(botShareCreateDeps(runtime), { ...params, fromTemplate })
      : null
    const made = await runtime.parts.bots.records.createFromOffer(
      { ...(template?.params ?? params), fromOffer },
      template?.origin,
      template?.finish
    )
    if (made.existing) {
      // Already created from this card (another window, or Create and Edit at once): that bot,
      // with no second first turn.
      if (!made.bot) {
        throw new InvalidArgumentError('A bot was already created from that card, then deleted.')
      }
      return changedBotAnswer(context, made.bot)
    }
    bot = made.bot!
  } else if (fromTemplate) {
    bot = await createBotFromTemplate(botShareCreateDeps(runtime), { ...params, fromTemplate })
  } else {
    bot = await runtime.parts.bots.records.create(params)
  }
  if (bot.projectId) {
    runtime.parts.events.notifyMcpServersChanged()
  }
  // Made in Hand to bot: its first turn is the hand-over, once the workspace is under its home.
  if (takingOver) {
    return changedBotAnswer(context, bot)
  }
  // The bot speaks first: its first-run rules turn this into a greeting. Made for workspaces, it then
  // offers to take them over; made from another app's bot, its first turn brings that bot over; made
  // from a link, it says whose; made from a template, it says which.
  const first = runtimeBotChats(runtime).sendToChat(
    bot.id,
    'owner',
    handOff ? botMadeForWorkspacesKickoff(handOff) : botFirstKickoff(bot),
    'bot-created'
  )
  first.catch((error: unknown) => console.warn('[bots] first-run kickoff failed:', error))
  return changedBotAnswer(context, bot)
}
