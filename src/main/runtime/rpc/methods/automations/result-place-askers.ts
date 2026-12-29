import type { PlaceAskers } from '../../../../automations/bot-result-place'
import { turnActsForOwner } from '../../../../bots/access/bot-request-asker'
import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import { actsForOwner } from '../../../../../shared/bots/access/bot-acts-for'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { isPersonRpcCaller } from '../../callers/rpc-caller-identity'
import type { RpcContext } from '../../core'
import { readBotTurn } from '../orchestration/messaging/bot-recipient'

/** Whom the calling turn acts for when it names a channel for results and that isn't the owner alone, so
 *  a place they may not see is refused; one Orca can't read is nobody it can name. */
export async function resultPlaceAskers(
  context: RpcContext,
  caller: string | undefined,
  target: AutomationBotTarget | undefined
): Promise<{ askers?: PlaceAskers }> {
  const sessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId ?? caller
  const resultsTo = target?.resultsTo
  if (
    !sessionId ||
    isPersonRpcCaller(context) ||
    typeof resultsTo !== 'object' ||
    !('channel' in resultsTo)
  ) {
    return {}
  }
  const { runtime } = context
  try {
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const { turn } = await readBotTurn(runtime, db, sessionId)
    const { carried = [] } = turn
    return turnActsForOwner(turn) && (carried.length === 0 || actsForOwner(carried))
      ? {}
      : { askers: [...turn.askers, ...carried] }
  } catch (error) {
    console.warn('[automations] could not read whom a result place is for', error)
    return { askers: [{ kind: 'unknown' }] }
  }
}
