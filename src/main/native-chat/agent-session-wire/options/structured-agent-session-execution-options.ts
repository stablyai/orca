import {
  readAgentSessionExecutionOptions,
  type AgentSessionExecutionOptions
} from '#shared/agent-session/options/protocol/agent-session-execution-options'
import {
  refuse,
  type AgentSessionWireRefusal
} from '#shared/agent-session/failures/agent-session-wire-refusals'
import { unpickedFastModeIsOff } from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { ULTRACODE_EFFORT } from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import type { AgentSessionTurnContext } from '../operations/structured-agent-session-turns'
import { structuredAgentSessionOptionOverridesRefusal } from './structured-agent-session-option-intent'

/** Capture send-specific choices or saved defaults once under the acceptance lane. */
export function captureStructuredExecutionOptions(
  ctx: Pick<AgentSessionTurnContext, 'agents' | 'agent' | 'persistedOptions'>,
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
          // A client that can't name it keeps the chat's own; a model that lacks the size skips it.
          ...(saved.contextWindow ? { contextWindow: saved.contextWindow } : {}),
          // An older client names it only as an effort, so the chat's own setting stands otherwise.
          ...(saved.ultracode
            ? { ultracode: selection.effort === ULTRACODE_EFFORT ? 'true' : saved.ultracode }
            : {}),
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
  const options = readAgentSessionExecutionOptions(candidate)
  if (!options) {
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
      Object.entries(options).filter(([key]) => !(ctx.agent === 'codex' && key === 'fastMode'))
    )
  )
  return refusal ? { refusal } : { options }
}

/** The model and effort the chat was created with, which its opening message runs on as a send's
 *  carried ones do. */
export function openingMessageOptions(options: Readonly<Record<string, string>> | undefined): {
  options?: AgentSessionExecutionOptions
} {
  const { model, effort, ultracode, interactionMode } = options ?? {}
  const captured = readAgentSessionExecutionOptions({
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(ultracode ? { ultracode } : {}),
    ...(interactionMode ? { interactionMode } : {})
  })
  return captured && Object.keys(captured).length > 0 ? { options: captured } : {}
}
