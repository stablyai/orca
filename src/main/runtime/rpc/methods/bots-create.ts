// Local CLI requests need one desktop confirmation. Chat offers are accepted by the owner.
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { BotCreate, type BotCreateParams } from '../../../../shared/rpc-contract/bots-params'
import { botFirstKickoff } from '../../../../shared/bots/bot-import'
import { botMadeForWorkspacesKickoff } from '../../../../shared/bots/bot-made-for-workspaces'
import { runtimeBotChats } from '../../../bots/bot-chat-session'
import { ownerOnly } from './bots-caller-gates'
import { createBotFromShare } from '../../../bots/sharing/bot-share-create'
import { botTemplateCreation, createBotFromTemplate } from '../../../bots/bot-template-create'
import { botShareCreateDeps } from './bots-share-create-deps'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'

export const BOT_CREATE_METHOD = defineMethod({
  name: 'bots.create',
  permission: 'workspace',
  share: 'not-shared',
  params: BotCreate,
  handler: async (input, context) => {
    const { runtime } = context
    runtime.bots.assertEnabled()
    const { handOff, takingOver, fromOffer, fromShare, fromTemplate, ...params } =
      context.caller?.kind === 'local-cli'
        ? await approvedLocalBot(input, context)
        : ownerBot(input, context)
    let bot
    if (fromShare) {
      bot = await createBotFromShare(botShareCreateDeps(runtime), { ...params, fromShare })
    } else if (fromOffer) {
      if (!runtime.bots.list().some((entry) => entry.id === fromOffer.botId)) {
        throw new InvalidArgumentError('The bot that proposed this bot is gone.')
      }
      // A template offer is still made once per card, its package installed in that same step.
      const template = fromTemplate
        ? botTemplateCreation(botShareCreateDeps(runtime), { ...params, fromTemplate })
        : null
      const made = await runtime.bots.createFromOffer(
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
        return { bot: made.bot }
      }
      bot = made.bot!
    } else if (fromTemplate) {
      bot = await createBotFromTemplate(botShareCreateDeps(runtime), { ...params, fromTemplate })
    } else {
      bot = await runtime.bots.create(params)
    }
    if (bot.projectId) {
      runtime.notifyMcpServersChanged?.()
    }
    // Made in Hand to bot: its first turn is the hand-over, once the workspace is under its home.
    if (takingOver) {
      return { bot }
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
    return { bot }
  }
})

function ownerBot(input: BotCreateParams, context: RpcContext): BotCreateParams {
  ownerOnly(
    context,
    'A bot can’t create a bot. Propose one with `orca bot create --offer`; your owner creates it from the card.'
  )
  return input
}

let awaitingApproval = false

async function approvedLocalBot(
  input: BotCreateParams,
  context: RpcContext
): Promise<BotCreateParams> {
  const { name, agent } = input
  if (
    !name ||
    !agent ||
    /[\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(name) ||
    Object.keys(input).some((key) => key !== 'name' && key !== 'agent')
  ) {
    throw new InvalidArgumentError('Local bot creation requires only a name and agent.')
  }
  const confirm = getRuntimeDesktopSurface().confirmBotCreation
  if (!confirm || context.plugin || (context.callerScope && context.callerScope.kind !== 'owner')) {
    throw new InvalidArgumentError('Bot creation needs approval in the local Orca desktop.')
  }
  if (awaitingApproval) {
    throw new InvalidArgumentError('Another bot creation request is awaiting approval.')
  }
  const { runtime } = context
  const windowId = runtime.getAuthoritativeWindowId(
    'Open the local Orca window to approve bot creation.'
  )
  const timeout = AbortSignal.timeout(90_000)
  const signal = context.signal ? AbortSignal.any([context.signal, timeout]) : timeout
  awaitingApproval = true
  try {
    if (
      signal.aborted ||
      !(await confirm(windowId, name, agent, signal)) ||
      signal.aborted ||
      !runtime.isAuthoritativeWindowLive(windowId)
    ) {
      throw new InvalidArgumentError('Bot creation was not approved in the local Orca window.')
    }
    return { name, agent }
  } finally {
    awaitingApproval = false
  }
}
