// `bots.create`: the owner's New bot, in Orca (desktop or phone). A bot only proposes one
// (`bots.createOffer`); creating from its card records the new bot against that card.
import type { Bot } from '../../../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { BotCreate, type BotCreateParams } from '../../../../../../shared/rpc-contract/bots-params'
import { botFirstKickoff } from '../../../../../../shared/bots/create/bot-import'
import {
  botMadeForWorkspacesKickoff,
  type HandedWorkspace
} from '../../../../../../shared/bots/workspaces/bot-made-for-workspaces'
import { isCliBotCreateAllowed } from '../../../../../bots/bot-cli-create'
import { runtimeBotChats } from '../../../../../bots/chats/bot-chat-session'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { botCreateCaller } from '../access/caller-gates'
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

/** Verify caller-supplied handOff ids belong to this local host and use the host's workspace names. */
export async function resolveLocalCliHandOffWorkspaces(
  runtime: Pick<OrcaRuntimeService, 'showManagedWorktree'>,
  handOff: readonly HandedWorkspace[] | undefined
): Promise<HandedWorkspace[] | undefined> {
  if (!handOff?.length) {
    return undefined
  }
  const verified: HandedWorkspace[] = []
  for (const entry of handOff) {
    let worktree: { id: string; displayName?: string }
    try {
      worktree = await runtime.showManagedWorktree(`id:${entry.id}`, LOCAL_EXECUTION_HOST_ID)
    } catch (error) {
      if (error instanceof InvalidArgumentError) {
        throw error
      }
      throw new InvalidArgumentError(`Unknown local workspace for handOff: ${entry.id}`)
    }
    const id = String(worktree.id)
    if (!verified.some((item) => item.id === id)) {
      verified.push({ id, name: String(worktree.displayName || id) })
    }
  }
  return verified
}

async function createOwnerBot(
  input: Omit<BotCreateParams, 'clientWriteId'>,
  context: RpcContext
): Promise<{ bot: Bot }> {
  const { runtime } = context
  runtime.bots.assertEnabled()
  // A bot proposes new bots (`bot create --offer`); only its owner creates one, in Orca, unless the
  // host allows local CLI creation (Settings › Bots or `orca serve --allow-cli-bot-create`).
  botCreateCaller(context, input, isCliBotCreateAllowed(runtime.requireStore().getSettings()))
  const { handOff, takingOver, fromOffer, fromShare, fromTemplate, ...params } = input
  const verifiedHandOff =
    context.caller?.kind === 'local-cli'
      ? await resolveLocalCliHandOffWorkspaces(runtime, handOff)
      : handOff
  let bot: Bot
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
    runtime.parts.events.notifyMcpServersChanged()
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
    verifiedHandOff?.length ? botMadeForWorkspacesKickoff(verifiedHandOff) : botFirstKickoff(bot),
    'bot-created'
  )
  first.catch((error: unknown) => console.warn('[bots] first-run kickoff failed:', error))
  return { bot }
}
