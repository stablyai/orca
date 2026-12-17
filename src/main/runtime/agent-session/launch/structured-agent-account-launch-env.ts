// The environment an agent's new chat launches with on its current account, as far as it decides
// which config files the agent reads.
import { agentAccountHomeEnv } from '../../../mcp-servers/agent-account-home-env'
import { hasAgentOwnMcpConfig } from '../../../mcp-servers/agent-own-mcp-server-names'
import { structuredAgentHostLaunchSources } from './structured-agent-launch-support'

/** Undefined when this host can't resolve the agent's launch. */
export async function structuredAgentAccountLaunchEnv(
  agent: string,
  runtime: Parameters<typeof structuredAgentHostLaunchSources>[1]
): Promise<NodeJS.ProcessEnv | undefined> {
  const release = new AbortController()
  try {
    const sources = await structuredAgentHostLaunchSources(agent, runtime, release.signal)
    return agentAccountHomeEnv(agent, sources.accountHome, sources.env)
  } catch {
    return undefined
  } finally {
    release.abort()
  }
}

/** Lazy memoized launch-env resolver for agents whose own MCP config Orca reads. */
export function lazyAgentAccountLaunchEnv(
  agent: string,
  runtime: Parameters<typeof structuredAgentHostLaunchSources>[1]
): (() => Promise<NodeJS.ProcessEnv | undefined>) | undefined {
  if (!hasAgentOwnMcpConfig(agent)) {
    return undefined
  }
  let resolved: Promise<NodeJS.ProcessEnv | undefined> | undefined
  return () => (resolved ??= structuredAgentAccountLaunchEnv(agent, runtime))
}
