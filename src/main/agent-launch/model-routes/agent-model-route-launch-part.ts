import {
  agentModelRoute,
  agentModelRouteEndpoint,
  routedSessionCommandSettings
} from '../../../shared/agent-launch/model-routes/agent-model-routes'
import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'
import type { StructuredAgentLaunchPartResolver } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { recordSessionRouteEndpoint } from './agent-model-route-store'

/** The agent's part reads command settings and environment in which its chat's saved model route is applied. */
export function routedLaunchPart<L>(
  part: StructuredAgentLaunchPartResolver<L>
): StructuredAgentLaunchPartResolver<L> {
  return (basis, identity) => {
    const route = agentModelRoute(
      basis.commandSettings(),
      basis.record.provider,
      basis.record.options?.model
    )
    recordSessionRouteEndpoint(basis.record.sessionId, agentModelRouteEndpoint(route))
    const routeEnv = route?.env
    return part(
      {
        ...basis,
        commandSettings: routedSessionCommandSettings(basis),
        ...(routeEnv
          ? {
              launchEnv: () =>
                overlayEnvironmentVariables(basis.launchEnv(), routeEnv, process.platform),
              environment: async () =>
                overlayEnvironmentVariables(await basis.environment(), routeEnv, process.platform)
            }
          : {})
      },
      identity
    )
  }
}
