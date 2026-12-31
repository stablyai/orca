// An ACP agent's bot tools reach it as the `mcpServers` of the session it opens or reopens, sent over
// stdin, so they need no folder trust or config file, and a session started anywhere else never sees them.
import type { McpServer } from '../../acp/generated/acp-protocol.generated'
import { acpMcpServer, withAbsoluteMcpCommands } from '../../acp/launch/acp-mcp-server'
import { wrapAntigravityAcpMcpServers } from '../../antigravity/acp/antigravity-acp-mcp-servers'
import type { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { mcpServerSetKey } from '../../mcp-servers/mcp-server-set-key'

function acpBotMcpServers(tools: SessionMcpTools): McpServer[] {
  return tools.servers.map(acpMcpServer)
}

/** A launch's servers: Orca's (none when its tools are off) beside the agent's own, Orca's winning
 *  a shared name. `toolsKey` keys only Orca's; none when the agent's own couldn't be read (`ownRead`
 *  false: their names decide which of Orca's it gets), so no launch compares an unknown set. */
export async function acpLaunchServers(
  tools: SessionMcpTools,
  own: readonly McpServer[],
  toolsOff: unknown,
  ownRead: boolean,
  launchContext?: {
    agent: string
    dataDirectory: string
    /** `AcpLaunchSpec.absoluteMcpCommands`: the child environment and session folder each stdio
     *  command is resolved from. */
    absoluteCommandsIn?: {
      env: Readonly<Record<string, string>>
      cwd: string
      keepUnresolved?: boolean
    }
  }
): Promise<{ mcpServers: McpServer[]; orcaMcpServerNames: string[]; toolsKey?: string }> {
  const rawOrca = toolsOff ? [] : acpBotMcpServers(tools)
  const orca = launchContext
    ? await wrapAntigravityAcpMcpServers(
        launchContext.agent,
        rawOrca,
        launchContext.dataDirectory,
        {
          botId: tools.botId
        }
      )
    : rawOrca
  const orcaNames = new Set(rawOrca.map((bot) => bot.name))
  const ownKept = own.filter((one) => !orcaNames.has(one.name))
  const absolute = launchContext?.absoluteCommandsIn
  const resolutionOptions = absolute?.keepUnresolved ? { keepUnresolved: true } : undefined
  const deliveredOrca = absolute
    ? await withAbsoluteMcpCommands(orca, absolute.env, absolute.cwd, resolutionOptions)
    : orca
  const deliveredOwn = absolute
    ? await withAbsoluteMcpCommands(ownKept, absolute.env, absolute.cwd, resolutionOptions)
    : ownKept
  const mcpServers = [...deliveredOrca, ...deliveredOwn]
  // Key the delivered servers so newly installed or re-resolved commands refresh kept sessions.
  return {
    mcpServers,
    orcaMcpServerNames: deliveredOrca.map((server) => server.name),
    ...(ownRead ? { toolsKey: await mcpServerSetKey(deliveredOrca) } : {})
  }
}
