import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  agentModelRoute,
  routedSessionCommandSettings
} from '../../../shared/agent-launch/model-routes/agent-model-routes'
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

/** A chat saved on a routed model launches its route's command; any other keeps `resolveCommand`. */
export function routedAgentCommand<R extends ResolveCommand | undefined>(
  agent: TuiAgent,
  basis: Parameters<typeof routedSessionCommandSettings<StructuredAgentCommandSettings>>[0],
  resolveCommand: R
): { resolveCommand?: ResolveCommand } {
  if (agentModelRoute(basis.commandSettings(), agent, basis.record.options?.model)) {
    const settings = routedSessionCommandSettings(basis)
    return {
      resolveCommand: (options) => resolveStructuredAgentCommandAsync(agent, settings(), options)
    }
  }
  return resolveCommand ? { resolveCommand } : {}
}

/** A Claude chat saved on a routed model launches its route's command; any other keeps `resolveCommand`. */
export function routedClaudeCommand(
  basis: Parameters<typeof routedSessionCommandSettings<StructuredAgentCommandSettings>>[0],
  resolveCommand: ClaudeEnvDeps['resolveCommand']
): Pick<ClaudeEnvDeps, 'resolveCommand'> {
  return routedAgentCommand('claude', basis, resolveCommand)
}
