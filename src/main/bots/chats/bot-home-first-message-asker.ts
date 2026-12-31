// Who asked a New Home Chat's first message: the calling chat's turn, or the Home's own person.
import type { Bot } from '#shared/bot-types'
import { distinctAskers, type BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { botHomeActsFor, type BotHomeOf } from '#shared/bots/chats/bot-home-of'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readBotWriteTurn } from '../../runtime/rpc/methods/bots/access/write-turn'
import { requestAskedBy } from '../access/bot-request-askers-of'

/** Keeps the resetting turn's askers on the new Home's first message, so a Member's command is still
 *  refused in the turn it opens; a Home without a calling turn keeps its own person. A failed read
 *  stops the reset instead of stamping the Home's person. */
export async function newHomeFirstMessageAsk(
  runtime: OrcaRuntimeService,
  bot: Pick<Bot, 'id' | 'shares'>,
  of: BotHomeOf,
  caller: string | undefined
): Promise<BotRequestAsker[]> {
  const read = caller ? await readBotWriteTurn(runtime, caller, undefined) : null
  const askers = read ? [...requestAskedBy(read.turn), ...(read.turn.carried ?? [])] : []
  const unnamed = read?.turn.typedByUnnamed === true || read?.turn.goesOn?.typedByUnnamed === true
  const asked = distinctAskers(unnamed ? [...askers, { kind: 'unknown' }] : askers)
  return asked.length > 0 ? asked : botHomeActsFor(bot, of)
}
