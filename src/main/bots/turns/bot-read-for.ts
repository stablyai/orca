// Whether a bot's read is for someone who may only ask, as Orca tells the cloud. The owner's turn says
// owner (`botTurnFor`), and a teammate with full access gets what the owner gets.
import type { BotTurnPerson } from '#shared/bots/access/bot-acts-for'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotActingTurn } from '../access/bot-request-asker'
import { runningTurnOf, sameSession, whomTurnIsFor } from './bot-turn-for'

/** `whomTurnIsFor` by today's access to the bot, in a chat of any app or of none. */
export function whomBotTurnIsFor(
  runtime: { parts: { bots: Pick<OrcaRuntimeService['parts']['bots'], 'records'> } },
  botId: string,
  turn: BotActingTurn
): BotTurnPerson {
  const { shareRoles } = runtime.parts.bots.records
  return whomTurnIsFor(turn, (accountId) => shareRoles.accessOf({ botId, accountId }) === 'full')
}

/** For a read `botTurnFor` doesn't call the owner's. `verifiedSessionId`: the chat Orca verified the
 *  read came from. */
export async function readIsForAnother(
  runtime: OrcaRuntimeService,
  botId: string,
  sessionId: string,
  verifiedSessionId: string | undefined,
  known?: BotActingTurn
): Promise<boolean> {
  if (verifiedSessionId !== undefined && !sameSession(verifiedSessionId, sessionId)) {
    return true
  }
  try {
    const turn = known ?? (await runningTurnOf(runtime, sessionId))
    const whom = whomBotTurnIsFor(runtime, botId, turn)
    if (whom.kind === 'person' || (whom.kind === 'unknown' && whom.notOwner)) {
      return true
    }
    // Only a chat from before Orca kept whom it acts for can't say: the turn's askers count its people.
    return verifiedSessionId === undefined && turn.askers.some((asker) => asker.kind !== 'unknown')
  } catch (error) {
    console.warn('[bots] could not read whom a read is for', error)
    return true
  }
}
