import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { ModelInfo, SessionModelState } from '../generated/acp-protocol.generated'

/** A model row's size choices; a model with no choice has none. */
export function acpModelContextWindows(
  dialect: AcpDialect['contextWindows'],
  model: ModelInfo | undefined
): Pick<AgentSessionModelOption, 'contextWindows' | 'defaultContextWindow'> {
  const listed = model && dialect?.read(model)
  return listed
    ? {
        contextWindows: listed.sizes,
        ...(listed.defaultSize ? { defaultContextWindow: listed.defaultSize } : {})
      }
    : {}
}

/** The size picked for the running model; undefined while it runs its own. */
export function acpPickedContextWindow(
  dialect: AcpDialect['contextWindows'],
  state: SessionModelState | null,
  model: string | undefined
): string | undefined {
  const info = state?.availableModels.find(({ modelId }) => modelId === model)
  return info && dialect?.read(info)?.picked
}

/** Session state after the agent reports `model` runs `size`, or its own size when absent.
 *  Grok 1.x keeps naming the last pick under a model that does not list it, which runs its own. */
export function withAcpContextWindow(
  dialect: AcpDialect['contextWindows'],
  state: SessionModelState | null,
  model: string,
  size: string | undefined
): SessionModelState | null {
  if (!state || !dialect) {
    return state
  }
  return {
    ...state,
    availableModels: state.availableModels.map((info) =>
      info.modelId === model
        ? {
            ...info,
            _meta: {
              ...info._meta,
              ...dialect.meta(dialect.read(info)?.sizes.find(({ value }) => value === size)?.value)
            }
          }
        : info
    )
  }
}
