import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { printResult } from '../output/command-result-output'

export const MCP_LIST_HANDLERS: Record<string, CommandHandler> = {
  'mcp set-loading': async ({ client, flags, json }) => {
    const id = getRequiredStringFlag(flags, 'id')
    const mode = getRequiredStringFlag(flags, 'mode')
    if (mode !== 'direct' && mode !== 'on-demand') {
      throw new RuntimeClientError('invalid_argument', '--mode must be direct or on-demand')
    }
    const response = await client.call('mcpServers.setToolLoading', { id, mode })
    const { name } = response.result.server
    printResult(
      { ...response, result: { id, name, mode } },
      json,
      () => `${name} uses ${mode} tool loading for new sessions.`
    )
  },
  'mcp list': async ({ client, json }) => {
    const response = await client.call('mcpServers.list', {})
    // The host view also contains command lines, URLs and sign-in details.
    const servers = response.result.servers.map((server) => ({
      id: server.id,
      name: server.name,
      transport: server.transport,
      toolLoading: server.onDemand ? 'on-demand' : 'direct',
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
                `${server.name}\t${server.transport}\t${server.id}${server.toolLoading === 'on-demand' ? '\ton-demand' : ''}`
            )
            .join('\n')
        : 'No MCP servers configured on this Orca host.'
    )
  }
}
