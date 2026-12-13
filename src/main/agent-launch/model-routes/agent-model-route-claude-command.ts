import {
  agentModelRoute,
  routedSessionCommandSettings
} from '../../../shared/agent-launch/model-routes/agent-model-routes'
import {
  resolveStructuredAgentCommandAsync,
  type StructuredAgentCommandSettings
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { ClaudeEnvDeps } from '../../claude/structured/launch/claude-structured-child-env'

/** A Claude chat saved on a routed model launches its route's command; any other keeps `resolveCommand`. */
export function routedClaudeCommand(
  basis: Parameters<typeof routedSessionCommandSettings<StructuredAgentCommandSettings>>[0],
  resolveCommand: ClaudeEnvDeps['resolveCommand']
): Pick<ClaudeEnvDeps, 'resolveCommand'> {
  if (agentModelRoute(basis.commandSettings(), 'claude', basis.record.options?.model)) {
    const settings = routedSessionCommandSettings(basis)
    return {
      resolveCommand: (options) => resolveStructuredAgentCommandAsync('claude', settings(), options)
    }
  }
  return resolveCommand ? { resolveCommand } : {}
}
