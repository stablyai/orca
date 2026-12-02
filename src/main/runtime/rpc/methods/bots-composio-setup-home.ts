// Whose Home a bot's Composio setup cards and turns land in: the person who last pressed one of its
// setup buttons, so a teammate's setup stays in their own Home Chat and never in the owner's.
import { botHome, type BotHomeOf } from '../../../../shared/bots/bot-home-of'
import type { Bot } from '../../../../shared/bot-types'
import { callerBotHome } from '../../../bots/team-share/bot-share-chats'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../core'
import type { ComposioSetupChat } from '../../../composio/composio-setup'
import { runtimeBotChats } from '../../../bots/bot-chat-session'

const homes = new WeakMap<OrcaRuntimeService, Map<string, BotHomeOf>>()

function homesOf(runtime: OrcaRuntimeService): Map<string, BotHomeOf> {
  let kept = homes.get(runtime)
  if (!kept) {
    kept = new Map()
    homes.set(runtime, kept)
  }
  return kept
}

/** The Home the bot's setup writes to; the owner's until someone else presses a setup button. */
export function composioSetupHomeOf(runtime: OrcaRuntimeService, botId: string): BotHomeOf {
  return homesOf(runtime).get(botId) ?? 'owner'
}

/** The chat that Home is, once opened. */
export function composioSetupChatOf(runtime: OrcaRuntimeService, bot: Bot): string | undefined {
  return botHome(bot, composioSetupHomeOf(runtime, bot.id)) ?? undefined
}

/** The setup's chat deps: its turns and cards in that Home. */
export function composioSetupChatDeps(
  runtime: OrcaRuntimeService,
  botOf: (botId: string) => Bot
): Pick<ComposioSetupChat, 'tellBot' | 'chatOf'> {
  return {
    tellBot: (botId, line) =>
      runtimeBotChats(runtime).sendToChat(
        botId,
        composioSetupHomeOf(runtime, botId),
        line,
        'card-answer'
      ),
    chatOf: (botId) => composioSetupChatOf(runtime, botOf(botId))
  }
}

/** A person's setup button (`pressed`, as a sign-in started from a card is): what follows lands in
 *  their Home. An agent's call keeps the last one. */
export function noteComposioSetupHome(context: RpcContext, botId: string, pressed = true): void {
  if (pressed && !isAgentRpcCaller(context.caller)) {
    homesOf(context.runtime).set(botId, callerBotHome(context))
  }
}
