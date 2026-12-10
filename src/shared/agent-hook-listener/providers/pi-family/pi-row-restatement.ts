import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import type { AgentHookEventPayload } from '../../listener-event'

type PiRowChange = {
  agentType?: unknown
  model?: string
  modelSwitchCommand?: unknown
  subagents?: unknown
}

/** Pi posts that change the model or children of an existing row without stating its turn. */
export function isPiRowRestatement(source: unknown, eventName: unknown): boolean {
  return (
    (source === 'pi' || source === 'omp' || source === 'prime-agent') &&
    (eventName === 'model_select' || eventName === 'subagents_update')
  )
}

/** Restate inter-turn model/child changes on an existing visible row; hidden resume placeholders carry no state. */
export function restatePiRow(
  previous: AgentHookEventPayload | undefined,
  eventName: unknown,
  { agentType, model, modelSwitchCommand, subagents }: PiRowChange
): ParsedAgentStatusPayload | null {
  if (
    !previous ||
    previous.providerSessionOnly === true ||
    previous.payload.agentType !== agentType ||
    (eventName === 'model_select' && !model)
  ) {
    return null
  }
  return normalizeAgentStatusPayload({
    ...previous.payload,
    // OMP stamps its model on every post, so a roster post can outlive the model_select it replaced.
    ...(model ? { model, modelSwitchCommand } : {}),
    subagents
  })
}
