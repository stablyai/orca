import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import { hookLeadTurnState } from '../../../shared/agent-status/lifecycle/hook-lead-turn-state'

const leadTurn = (row: AgentHookEventPayload | undefined) =>
  row ? hookLeadTurnState(row.payload) : null

export type RestoredStateEdges = { tokenChanged: boolean; turnKeys: Set<string> }

/** Records a row mutation's restored-state edge, which schedules its save ahead of the batch. */
export function noteRestoredStateEdge(
  edges: RestoredStateEdges,
  paneKey: string,
  before: AgentHookEventPayload | undefined,
  after: AgentHookEventPayload | undefined
): void {
  const tokenChanged = before?.launchToken !== after?.launchToken
  if (tokenChanged || leadTurn(before) !== leadTurn(after)) {
    edges.tokenChanged ||= tokenChanged
    edges.turnKeys.add(paneKey)
  }
}
