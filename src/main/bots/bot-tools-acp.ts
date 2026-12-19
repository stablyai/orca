// An ACP agent's bot tools reach it as the `mcpServers` of the session it opens or reopens, sent over
// stdin, so they need no folder trust or config file, and a session started anywhere else never sees them.
import type { McpServer } from '../acp/generated/acp-protocol.generated'
import { acpMcpServer, withAbsoluteMcpCommands } from '../acp/launch/acp-mcp-server'
import { wrapAntigravityAcpMcpServers } from '../antigravity/antigravity-acp-mcp-servers'
import { withRelaySessionCorrelation } from './tool-relay/bot-tool-relay-grants'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { mcpServerSetKey } from '../mcp-servers/mcp-server-set-key'

export function acpBotMcpServers(tools: SessionMcpTools): McpServer[] {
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
    /** Correlates relayed MCP calls with this chat session for MCP Apps capture. */
    sessionId?: string
    /** `AcpLaunchSpec.absoluteMcpCommands`: the child environment and session folder each stdio
     *  command is resolved from. */
    absoluteCommandsIn?: { env: Readonly<Record<string, string>>; cwd: string }
  }
): Promise<{ mcpServers: McpServer[]; orcaMcpServerNames: string[]; toolsKey?: string }> {
  const rawOrca = toolsOff ? [] : acpBotMcpServers(tools)
  const correlatedOrca =
    launchContext?.sessionId !== undefined
      ? rawOrca.map((server) =>
          'url' in server && typeof server.url === 'string'
            ? {
                ...server,
                url: withRelaySessionCorrelation(server.url, {
                  sessionId: launchContext.sessionId!,
                  serverName: server.name
                })
              }
            : server
        )
      : rawOrca
  const orca = launchContext
    ? await wrapAntigravityAcpMcpServers(
        launchContext.agent,
        correlatedOrca,
        launchContext.dataDirectory,
        {
          botId: tools.botId
        }
      )
    : correlatedOrca
  const orcaNames = new Set(rawOrca.map((bot) => bot.name))
  const ownKept = own.filter((one) => !orcaNames.has(one.name))
  const absolute = launchContext?.absoluteCommandsIn
  const deliveredOrca = absolute
    ? await withAbsoluteMcpCommands(orca, absolute.env, absolute.cwd)
    : orca
  const deliveredOwn = absolute
    ? await withAbsoluteMcpCommands(ownKept, absolute.env, absolute.cwd)
    : ownKept
  const mcpServers = [...deliveredOrca, ...deliveredOwn]
  // The names as stored, so a PATH change alone never reads as different tools.
  return {
    mcpServers,
    orcaMcpServerNames: deliveredOrca.map((server) => server.name),
    ...(ownRead ? { toolsKey: await mcpServerSetKey(orca) } : {})
  }
}
