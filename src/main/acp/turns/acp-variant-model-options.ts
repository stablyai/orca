import type { AgentSessionExecutionOptions } from '../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'

/** A concrete variant id names a row plus effort, so later sends prove both independently. */
export function withVariantModel(
  session: AcpStructuredSession,
  options: AgentSessionExecutionOptions
): AgentSessionExecutionOptions {
  const variant = session.spec.dialect.modelVariant
  const model = options.model
  if (!variant || !model) {
    return options
  }
  const parsed = variant.parse(model)
  if (!parsed || parsed.effort === undefined) {
    return options
  }
  return {
    ...options,
    model: parsed.max ? `${parsed.model}/max` : parsed.model,
    effort: options.effort ?? parsed.effort
  }
}
