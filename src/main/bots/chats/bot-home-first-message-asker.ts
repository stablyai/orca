// Who asked a New Home Chat's first message: the calling chat's turn, or the Home's own person.
import type { Bot } from '#shared/bot-types'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { botHomeActsFor, type BotHomeOf } from '#shared/bots/chats/bot-home-of'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readBotWriteTurn } from '../../runtime/rpc/methods/bots/access/write-turn'

/** Keeps the resetting turn's askers on the new Home's first message, so a Member's command is still
 *  refused in the turn it opens; a Home without a calling turn keeps its own person. */
export async function newHomeFirstMessageAsk(
  runtime: OrcaRuntimeService,
  bot: Pick<Bot, 'id' | 'shares'>,
  of: BotHomeOf,
  caller: string | undefined
): Promise<BotRequestAsker[]> {
  const read = caller ? await readBotWriteTurn(runtime, caller, undefined).catch(() => null) : null
  const asked = read?.turn.askedBy ?? []
  return asked.length > 0 ? asked : botHomeActsFor(bot, of)
}
