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
  composerDraft?: boolean
}

/** Pi posts that change the model, children or input box of an existing row without stating its turn. */
export function isPiRowRestatement(source: unknown, eventName: unknown): boolean {
  return (
    (source === 'pi' && eventName === 'composer_draft') ||
    ((source === 'pi' || source === 'omp' || source === 'prime-agent') &&
      (eventName === 'model_select' || eventName === 'subagents_update'))
  )
}

/** What Orca's Pi extension read from Pi's input box; absent from older extensions. */
export function readPiComposerDraftReport(
  hookPayload: Record<string, unknown>
): boolean | undefined {
  return typeof hookPayload.composer_draft === 'boolean' ? hookPayload.composer_draft : undefined
}

/** Restate inter-turn model/child/input box changes on an existing visible row; hidden resume placeholders carry no state. */
export function restatePiRow(
  previous: AgentHookEventPayload | undefined,
  eventName: unknown,
  { agentType, model, modelSwitchCommand, subagents, composerDraft }: PiRowChange
): ParsedAgentStatusPayload | null {
  if (
    !previous ||
    previous.providerSessionOnly === true ||
    previous.payload.agentType !== agentType ||
    // Typing does not prove that work restored after an Orca restart is still running.
    (eventName === 'composer_draft' && previous.restoredUnconfirmed === true) ||
    (eventName === 'model_select' && !model)
  ) {
    return null
  }
  return normalizeAgentStatusPayload({
    ...previous.payload,
    // OMP stamps its model on every post, so a roster post can outlive the model_select it replaced.
    ...(model ? { model, modelSwitchCommand } : {}),
    subagents,
    composerDraft
  })
}
