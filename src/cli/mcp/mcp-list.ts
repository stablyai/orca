import { isMcpServerEnabled } from '#shared/mcp-servers/mcp-servers'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'

export const MCP_LIST_HANDLERS: Record<string, CommandHandler> = {
  'mcp list': async ({ client, json }) => {
    const response = await client.call('mcpServers.list', {})
    // The host view also contains command lines, URLs and sign-in details.
    const servers = response.result.servers.map((server) => ({
      id: server.id,
      name: server.name,
      transport: server.transport,
      enabled: isMcpServerEnabled(server),
      agentsOff: server.agentsOff,
      enabledForNewWorkspaces: server.workspaces.later,
      enabledWorkspaceCount: server.workspaces.on.length,
      disabledWorkspaceCount: server.workspaces.off.length,
      pluginKey: server.plugin?.key ?? null
    }))
    printResult({ ...response, result: { servers } }, json, ({ servers }) =>
      servers.length
        ? servers
            .map(
              (server) =>
                `${server.name}\t${server.transport}\t${server.id}${server.enabled ? '' : '\tdisabled'}`
            )
            .join('\n')
        : 'No MCP servers configured on this Orca host.'
    )
  }
}
