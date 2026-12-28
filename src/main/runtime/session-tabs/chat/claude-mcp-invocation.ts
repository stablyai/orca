import { requireLegacyAgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { claudeConfigDirEnvPatch } from '../../../claude/structured/launch/claude-config-dir-pin'
import { resolveClaudeStructuredInvocation } from '../../../claude/structured/launch/claude-structured-launch-resolution'
import type { ClaudeLinearInvocation } from '../../../linear/claude-mcp/claude-linear-invocation'
import { createStructuredAgentEnvironmentResolvers } from '../../agent-session/environment/structured-agent-shell-environment'
import { claudeListingDeps } from '../../agent-session/model-catalog/structured-agent-model-catalog-discovery'
import type { agentModelCatalogDeps } from './agent-model-catalog-deps'

export async function claudeMcpInvocation(
  deps: ReturnType<typeof agentModelCatalogDeps>
): Promise<ClaudeLinearInvocation> {
  const environment = createStructuredAgentEnvironmentResolvers({
    prewarm: false,
    resolveShellEnvironmentPolicy: deps.resolveShellEnvironmentPolicy
  })
  const home = deps.resolveAgentAccountHome
    ? requireLegacyAgentSessionAccountHome(await deps.resolveAgentAccountHome('claude')).path
    : ''
  return resolveClaudeStructuredInvocation(claudeListingDeps({ deps, environment }), (base) => ({
    ...base,
    ...claudeConfigDirEnvPatch(home, { env: base })
  }))
}
