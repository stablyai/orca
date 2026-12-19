import type { McpHostList } from '../../shared/mcp-servers/mcp-servers'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'

export const MCP_LIST_HANDLERS: Record<string, CommandHandler> = {
  'mcp list': async ({ client, json }) => {
    const response = await client.call<McpHostList>('mcpServers.list', {})
    // The host view also contains command lines, URLs and sign-in details.
    const servers = response.result.servers.map((server) => ({
      id: server.id,
      name: server.name,
      transport: server.transport,
      agentsOff: server.agentsOff,
      enabledForNewWorkspaces: server.workspaces.later,
      enabledWorkspaceCount: server.workspaces.on.length,
      disabledWorkspaceCount: server.workspaces.off.length,
      pluginKey: server.plugin?.key ?? null
    }))
    printResult({ ...response, result: { servers } }, json, ({ servers }) =>
      servers.length
        ? servers.map((server) => `${server.name}\t${server.transport}\t${server.id}`).join('\n')
        : 'No MCP servers configured on this Quibo host.'
    )
  }
}
