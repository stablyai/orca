import { routedSessionCommandSettings } from '../../../shared/agent-launch/model-routes/agent-model-routes'
import type { StructuredAgentLaunchPartResolver } from '../../runtime/agent-session/launch/structured-agent-launch-composition'

/** The agent's part reads command settings in which its chat's saved model route is applied. */
export function routedLaunchPart<L>(
  part: StructuredAgentLaunchPartResolver<L>
): StructuredAgentLaunchPartResolver<L> {
  return (basis, identity) =>
    part({ ...basis, commandSettings: routedSessionCommandSettings(basis) }, identity)
}
