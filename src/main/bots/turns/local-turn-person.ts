// Whom a turn is for, for an action that a connector on this computer carries out.
import type { LocalTurnPerson } from '../../local-connectors/chat-actions'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readBotTurn } from '../../runtime/rpc/methods/orchestration/messaging/bot-recipient'
import { turnActsForOwner, type BotActingTurn } from '../access/bot-request-asker'
import { sameSession } from './bot-turn-for'

/** The owner, also for their automations and the reports of their workers; the one person who may
 *  only ask; else somebody unknown, who gets the least. */
export function personOfTurn(
  turn: Pick<BotActingTurn, 'askers' | 'typedByOwner' | 'typedByAnother'>
): LocalTurnPerson {
  if (turnActsForOwner(turn)) {
    return { kind: 'owner' }
  }
  const others = turn.askers.filter(
    (asker) => asker.kind === 'unknown' || (asker.kind === 'person' && asker.role !== 'owner')
  )
  const [person] = others
  return others.length === 1 && person?.kind === 'person' && !turn.typedByAnother
    ? person
    : { kind: 'unknown' }
}

/** `verifiedSessionId`: the chat that Orca verified the action came from. */
export async function whomLocalActionIsFor(
  runtime: OrcaRuntimeService,
  sessionId: string,
  verifiedSessionId: string | undefined
): Promise<LocalTurnPerson> {
  if (verifiedSessionId === undefined || !sameSession(verifiedSessionId, sessionId)) {
    return { kind: 'unknown' }
  }
  try {
    const { turn } = await readBotTurn(runtime, runtime.getOrchestrationDb(), sessionId)
    return personOfTurn(turn)
  } catch (error) {
    console.warn('[bots] could not read whom an action is for', error)
    return { kind: 'unknown' }
  }
}
