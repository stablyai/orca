// The environment and OpenCode release an agent's new chat launches with on its current account,
// as far as they decide which MCP config files the agent reads.
import type { BotToolsLaunchContext } from '../../../bots/tools/bot-tools-home'
import { agentAccountHomeEnv } from '../../../mcp-servers/agent-account-home-env'
import { hasAgentOwnMcpConfig } from '../../../mcp-servers/agent-own-mcp-server-names'
import { probeOpenCodeCliVersion } from '../../../opencode/model-launch/opencode-cli-version'
import { structuredAgentRuntimeMetadata } from '../installation/structured-agent-runtime-metadata'
import { structuredAgentHostLaunchSources } from './structured-agent-launch-support'

async function resolveOpenCodeRelease(
  resolved: { command: string; prefixArgs: string[] } | null,
  env: NodeJS.ProcessEnv
): Promise<1 | 2> {
  if (!resolved || resolved.prefixArgs.length > 0) {
    return 1
  }
  try {
    const capabilities = await probeOpenCodeCliVersion({
      executablePath: resolved.command,
      env
    })
    return capabilities.pluginApi === 'v2' ? 2 : 1
  } catch {
    return 1
  }
}

/** Undefined when this host can't resolve the agent's launch. */
export async function structuredAgentAccountLaunchContext(
  agent: string,
  runtime: Parameters<typeof structuredAgentHostLaunchSources>[1]
): Promise<BotToolsLaunchContext | undefined> {
  const release = new AbortController()
  try {
    const sources = await structuredAgentHostLaunchSources(agent, runtime, release.signal)
    const program = structuredAgentRuntimeMetadata(agent)?.chatProgram
    let resolved: Awaited<ReturnType<NonNullable<typeof program>['resolve']>> | null = null
    if (program) {
      try {
        resolved = await program.resolve(sources.env, sources.commandSettings)
      } catch {
        resolved = null
      }
    }
    const env = agentAccountHomeEnv(agent, sources.accountHome, resolved?.env ?? sources.env)
    const openCodeRelease =
      agent === 'opencode2'
        ? 2
        : agent === 'opencode'
          ? await resolveOpenCodeRelease(resolved, env)
          : undefined
    return { env, ...(openCodeRelease ? { openCodeRelease } : {}) }
  } catch {
    return undefined
  } finally {
    release.abort()
  }
}

/** Lazy memoized launch-context resolver for agents whose own MCP config Orca reads. */
export function lazyAgentAccountLaunchContext(
  agent: string,
  runtime: Parameters<typeof structuredAgentHostLaunchSources>[1]
): (() => Promise<BotToolsLaunchContext | undefined>) | undefined {
  if (!hasAgentOwnMcpConfig(agent)) {
    return undefined
  }
  let resolved: Promise<BotToolsLaunchContext | undefined> | undefined
  return () => (resolved ??= structuredAgentAccountLaunchContext(agent, runtime))
}
