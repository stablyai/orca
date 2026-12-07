import { ORCA_ACP_DIRECT_MCP_AGENT_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { StructuredAgentLaunchBasis } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { McpServer } from '../generated/acp-protocol.generated'
import { deliverHostMcpServersBesideConfig } from '../../mcp-servers/session-host-mcp-delivery'
import type { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { acpLaunchServers } from '../../bots/bot-tools-acp'
import { acpSpecRelays } from '../process/acp-relay-work-markers'
import type { AcpLaunchSpec } from './acp-launch-contract'
import { childEnvironmentView } from './acp-structured-launch-skill-roots'

export type AcpLaunchMcpInputs = {
  ownServers: McpServer[]
  ownRead: boolean
  tools: SessionMcpTools
  toolsOff: string | undefined
}

export async function loadAcpLaunchMcpInputs(
  spec: AcpLaunchSpec,
  basis: Pick<StructuredAgentLaunchBasis, 'readOnly' | 'record' | 'toolServers'>,
  input: {
    cwd: string
    env: Record<string, string>
    envToDelete: readonly string[]
    inherited: NodeJS.ProcessEnv
    launchedVersion: string | null
  }
): Promise<AcpLaunchMcpInputs> {
  const { cwd, env, envToDelete, inherited, launchedVersion } = input
  // The agent's own servers, which a same-named server from the host's list leaves running.
  const ownResult = basis.readOnly
    ? []
    : spec.ownMcpServers
      ? await spec.ownMcpServers({
          cwd,
          env: childEnvironmentView(env, inherited, envToDelete),
          version: launchedVersion
        })
      : []
  const ownServers = ownResult ?? []
  const tools = await deliverHostMcpServersBesideConfig(basis, spec.agent, {
    env,
    cwd,
    also: ownServers.map((one) => one.name),
    hostOff: !!spec.botToolsOff,
    relays: acpSpecRelays(spec),
    directBridged: spec.directBridgedMcp === true
  })
  // Leave toolsKey unset when own servers couldn't be read or a version-gated loader lacked a version.
  const ownRead = ownResult !== null && (!spec.ownMcpServers || launchedVersion !== null)
  return {
    ownServers,
    ownRead,
    tools,
    toolsOff: tools.servers.length > 0 ? spec.botToolsOff : undefined
  }
}

export function resolveAcpLaunchMcpServers(
  spec: AcpLaunchSpec,
  dataDirectory: string,
  mcp: AcpLaunchMcpInputs,
  env: {
    cwd: string
    env: Record<string, string>
    envToDelete: readonly string[]
    inherited: NodeJS.ProcessEnv
  }
) {
  return acpLaunchServers(mcp.tools, mcp.ownServers, mcp.toolsOff, mcp.ownRead, {
    agent: spec.agent,
    dataDirectory,
    absoluteCommandsIn: spec.absoluteMcpCommands
      ? { env: childEnvironmentView(env.env, env.inherited, env.envToDelete), cwd: env.cwd }
      : undefined
  })
}

export function withDirectBridgedMcpEnv(
  spec: Pick<AcpLaunchSpec, 'agent' | 'directBridgedMcp'>,
  env: Record<string, string>
): Record<string, string> {
  return spec.directBridgedMcp ? { ...env, [ORCA_ACP_DIRECT_MCP_AGENT_ENV]: spec.agent } : env
}

export function directBridgedMcpEnvToDelete(
  spec: Pick<AcpLaunchSpec, 'directBridgedMcp'>
): string[] {
  return spec.directBridgedMcp ? [] : [ORCA_ACP_DIRECT_MCP_AGENT_ENV]
}
