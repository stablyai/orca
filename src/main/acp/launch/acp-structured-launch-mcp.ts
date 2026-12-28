import { ORCA_ACP_DIRECT_MCP_AGENT_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { StructuredAgentLaunchBasis } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { McpServer } from '../generated/acp-protocol.generated'
import { deliverHostMcpServersBesideConfig } from '../../mcp-servers/session-host-mcp-delivery'
import type { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { acpLaunchServers } from '../../bots/tools/bot-tools-acp'
import { acpSpecRelays } from '../process/acp-relay-work-markers'
import type { AcpLaunchSpec } from './acp-launch-contract'
import { makeAcpInstructionsFolder } from './acp-instructions'
import { childEnvironmentView } from './acp-structured-launch-skill-roots'

export type AcpLaunchMcpInputs = {
  ownServers: McpServer[]
  args: string[]
  ownRead: boolean
  tools: SessionMcpTools
  toolsOff: string | undefined
}

export async function loadAcpLaunchMcpInputs(
  spec: Pick<
    AcpLaunchSpec,
    | 'agent'
    | 'botToolsOff'
    | 'directBridgedMcp'
    | 'ownMcpServers'
    | 'nativeMcpArgs'
    | 'privateTempDirectory'
    | 'signIn'
    | 'launchAccount'
    | 'sharedServer'
  > & { dialect?: Parameters<typeof acpSpecRelays>[0]['dialect'] },
  basis: {
    readOnly: StructuredAgentLaunchBasis['readOnly']
    record: { sessionId: string }
    toolServers: StructuredAgentLaunchBasis['toolServers']
  },
  input: {
    cwd: string
    env: Record<string, string>
    envToDelete: readonly string[]
    inherited: NodeJS.ProcessEnv
    launchedVersion: string | null
    command: string
    prefixArgs: readonly string[]
    dataDirectory: string
  }
): Promise<AcpLaunchMcpInputs> {
  const { cwd, env, envToDelete, inherited, launchedVersion } = input
  // The agent's own servers, which a same-named server from the host's list leaves running.
  const childEnv =
    !basis.readOnly && spec.ownMcpServers ? childEnvironmentView(env, inherited, envToDelete) : null
  const own =
    childEnv && spec.ownMcpServers
      ? await spec.ownMcpServers({ cwd, env: childEnv, version: launchedVersion })
      : []
  const tools = await deliverHostMcpServersBesideConfig(basis, spec.agent, {
    env,
    cwd,
    also: own.map((one) => one.name),
    hostOff: !!spec.botToolsOff,
    relays: acpSpecRelays(spec),
    directBridged: spec.directBridgedMcp === true
  })
  // A loader that needs the agent's version reads nothing without it (a kept agent's launch).
  const ownRead = !spec.ownMcpServers || launchedVersion !== null
  const nativeServers: McpServer[] = []
  const ownServers: McpServer[] = []
  for (const { native, ...server } of own) {
    if (!native) {
      ownServers.push(server)
    } else if (!tools.servers.some((bot) => bot.name === server.name)) {
      nativeServers.push(server)
    }
  }
  const args =
    nativeServers.length && spec.nativeMcpArgs && childEnv
      ? await spec.nativeMcpArgs({
          names: nativeServers.map((server) => server.name),
          command: input.command,
          prefixArgs: input.prefixArgs,
          cwd,
          env: childEnv,
          emptyFolder: () => makeAcpInstructionsFolder(input.dataDirectory, basis.record.sessionId)
        })
      : null
  if (!args) {
    ownServers.push(...nativeServers)
  }
  return {
    ownServers,
    args: args ?? [],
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
