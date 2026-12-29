import type { PlaceAskers } from '../../../../bots/runs/bot-result-place'
import { turnActsForOwner } from '../../../../bots/access/bot-request-asker'
import { requestAskersOf } from '../../../../bots/access/bot-request-askers-of'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import { actsForOwner } from '#shared/bots/access/bot-acts-for'
import { isPersonRpcCaller } from '../../callers/rpc-caller-identity'
import type { RpcContext } from '../../core'
import { callerActsIn } from '../orchestration/messaging/peer-mail-sending-askers'

/** Whom the calling turn acts for when it names a channel for results and that isn't the owner alone, so
 *  a place they may not see is refused; one Orca can't read is nobody it can name. */
export async function resultPlaceAskers(
  context: RpcContext,
  caller: string | undefined,
  target: AutomationBotTarget | undefined
): Promise<{ askers?: PlaceAskers }> {
  const resultsTo = target?.resultsTo
  if (isPersonRpcCaller(context) || typeof resultsTo !== 'object' || !('channel' in resultsTo)) {
    return {}
  }
  const { runtime, orchestrationCaller, orchestrationCompatibilityEvidence: evidence } = context
  const terminal = { address: evidence?.terminalHandle ?? '', paneKey: evidence?.paneKey ?? null }
  try {
    const acting = await callerActsIn(runtime, orchestrationCaller, terminal, caller)
    if (acting) {
      const { carried = [] } = acting.turn
      const byOwner =
        turnActsForOwner(acting.turn) && (carried.length === 0 || actsForOwner(carried))
      return byOwner ? {} : { askers: [...requestAskersOf(acting.turn), ...carried] }
    }
  } catch (error) {
    console.warn('[automations] could not read whom a result place is for', error)
  }
  return { askers: [{ kind: 'unknown' }] }
}
