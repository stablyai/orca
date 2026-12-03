import type { AutomationRunFailureCodeFields } from '../../shared/automations/history/automation-run-failure-copy'
import { automationRunModelId } from '../../shared/automations/history/automation-run-model-failure'
import type { BotRunResult } from './bot-run-results'
import type { BotTurnEnd } from './bot-run-turn-watch'

/** The code a bot run gets when its agent could not use its model, so the run page can say to
 *  change it in Edit. Only bot automations: Chat-surface automations keep their stored error.
 *  Only a turn's own failure row counts: a refused prompt's modelUnavailable may be OMP reading any
 *  unexpected /model reply as one. A run in an existing chat, where Edit cannot change the model,
 *  and a model that needs a newer agent, which Edit does not fix, keep their stored error too. */
export function botRunModelFailure(
  target: Pick<BotRunResult['target'], 'runsIn'>,
  ended: Extract<BotTurnEnd, { outcome: unknown }>
): AutomationRunFailureCodeFields {
  const { failure } = ended
  if (failure?.kind !== 'modelUnavailable' || failure.agentUpdate || target.runsIn !== 'new') {
    return {}
  }
  const model = automationRunModelId(failure.detail?.text)
  return { errorCode: 'agentModelUnavailable', ...(model ? { errorParams: { model } } : {}) }
}
