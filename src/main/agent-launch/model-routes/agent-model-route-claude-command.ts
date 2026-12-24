import type { AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  agentModelRoute,
  routedSessionCommandSettings,
  routedSessionLaunch
} from '../../../shared/agent-launch/model-routes/agent-model-routes'
import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'
import {
  resolveStructuredAgentCommandAsync,
  type StructuredAgentCommand,
  type StructuredAgentCommandSettings
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { ClaudeEnvDeps } from '../../claude/structured/launch/claude-structured-child-env'

type ResolveCommand = (options?: {
  pathEnv?: string | null
  homePath?: string
  signal?: AbortSignal
}) => Promise<StructuredAgentCommand> | StructuredAgentCommand

type RoutedBasis = Parameters<
  typeof routedSessionCommandSettings<StructuredAgentCommandSettings>
>[0]

/** Returns the route env for a chat's saved model. */
export function routedAgentEnv(
  agent: TuiAgent,
  basis: RoutedBasis
): Record<string, string> | undefined {
  const route = agentModelRoute(basis.commandSettings(), agent, basis.record.options?.model)
  return route?.env
}

export function overlayRoutedEnv(
  base: Record<string, string>,
  routeEnv: Record<string, string> | undefined
): Record<string, string> {
  return routeEnv ? overlayEnvironmentVariables(base, routeEnv, process.platform) : base
}

/** A chat saved on a routed model launches its route's command; any other keeps `resolveCommand`. */
export function routedAgentCommand<R extends ResolveCommand | undefined>(
  agent: TuiAgent,
  basis: RoutedBasis,
  resolveCommand: R
): { resolveCommand?: ResolveCommand } {
  const route = agentModelRoute(basis.commandSettings(), agent, basis.record.options?.model)
  if (route) {
    const settings = routedSessionCommandSettings(basis)
    return {
      resolveCommand: (options) => resolveStructuredAgentCommandAsync(agent, settings(), options)
    }
  }
  return resolveCommand ? { resolveCommand } : {}
}

/** A Claude chat saved on a routed model launches its route's command; any other keeps `resolveCommand`. */
export function routedClaudeCommand(
  basis: RoutedBasis,
  resolveCommand: ClaudeEnvDeps['resolveCommand']
): Pick<ClaudeEnvDeps, 'resolveCommand'> {
  return routedAgentCommand('claude', basis, resolveCommand)
}

export function routedAcpSessionLaunch(basis: RoutedBasis, spec: AcpLaunchSpec) {
  const route = agentModelRoute(
    basis.commandSettings(),
    basis.record.provider,
    basis.record.options?.model
  )
  const { ignoreAgentCommandSetting: _ignored, ...explicitRouteSpec } = spec
  return { spec: route ? explicitRouteSpec : spec, ...routedSessionLaunch(basis) }
}
