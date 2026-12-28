import {
  readAgentSessionExecutionOptions,
  type AgentSessionExecutionOptions
} from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import {
  refuse,
  type AgentSessionWireRefusal
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { unpickedFastModeIsOff } from '../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { STANDARD_SERVICE_TIER } from '#shared/agent-session/options/reconciliation/structured-agent-session-effective-tier'
import type { AgentSessionTurnContext } from '../operations/structured-agent-session-turns'
import { structuredAgentSessionOptionOverridesRefusal } from './structured-agent-session-option-intent'

/** Capture send-specific choices or saved defaults once under the acceptance lane. */
export function captureStructuredExecutionOptions(
  ctx: Pick<
    AgentSessionTurnContext,
    'sessionId' | 'adapter' | 'agents' | 'agent' | 'persistedOptions'
  >,
  supplied?: Readonly<Record<string, string>>,
  selection?: Readonly<Record<string, string>>
): { options: AgentSessionExecutionOptions } | { refusal: AgentSessionWireRefusal } {
  const saved = ctx.persistedOptions ?? {}
  const candidate: Record<string, string> =
    selection === undefined
      ? { ...saved, ...supplied }
      : {
          ...(saved.personality ? { personality: saved.personality } : {}),
          ...(saved.interactionMode ? { interactionMode: saved.interactionMode } : {}),
          ...selection
        }
  // A missing Fast pick has a definite baseline on hosts that offer it.
  if (
    candidate.fastMode === undefined &&
    unpickedFastModeIsOff(ctx.agent) &&
    ctx.agents.definition(ctx.agent)?.restingOptions.acceptsKey('fastMode')
  ) {
    candidate.fastMode = 'false'
  }
  // Host sends and /compact have no picker snapshot. Use the live child's in-memory projection.
  if (
    ctx.agent === 'codex' &&
    selection === undefined &&
    supplied?.serviceTier === undefined &&
    supplied?.fastMode === undefined &&
    saved.serviceTier &&
    saved.serviceTier !== STANDARD_SERVICE_TIER &&
    ctx.adapter.projectOptions?.(ctx.sessionId, candidate)?.options.serviceTier ===
      STANDARD_SERVICE_TIER
  ) {
    candidate.serviceTierInput = saved.serviceTier
    candidate.serviceTier = STANDARD_SERVICE_TIER
  }
  const options = readAgentSessionExecutionOptions(candidate)
  if (!options || (options.serviceTierInput && options.serviceTier !== STANDARD_SERVICE_TIER)) {
    return {
      refusal: refuse(
        'agent_session_operation_invalid',
        { reason: 'optionRejected' },
        'This message has an invalid choice.'
      )
    }
  }
  const refusal = structuredAgentSessionOptionOverridesRefusal(
    ctx.agents,
    ctx.agent,
    Object.fromEntries(
      Object.entries(options).filter(
        ([key]) => ctx.agent !== 'codex' || (key !== 'fastMode' && key !== 'serviceTierInput')
      )
    )
  )
  return refusal ? { refusal } : { options }
}

/** The model and effort the chat was created with, which its opening message runs on as a send's
 *  carried ones do. */
export function openingMessageOptions(options: Readonly<Record<string, string>> | undefined): {
  options?: AgentSessionExecutionOptions
} {
  const { model, effort, interactionMode } = options ?? {}
  const captured = readAgentSessionExecutionOptions({
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(interactionMode ? { interactionMode } : {})
  })
  return captured && Object.keys(captured).length > 0 ? { options: captured } : {}
}
