// mcpServers.discover, move, copy and agentFiles.allow: the servers in the agents' own MCP files.
import {
  McpServerAgentFilesAllow,
  McpServerDiscover,
  McpServerImport,
  McpServerMove
} from '#shared/rpc-contract/mcp-servers-params'
import { setMcpAgentFileAllowed } from '../../../../mcp-servers/mcp-host-list'
import { defineMethod, notShared } from '../../core'
import { changeOnHost, onHost } from './mcp-servers'
import {
  agentMcpImportHost,
  copyAgentMcpServer,
  importAgentMcpServer,
  listAgentMcpServers,
  moveAgentMcpServer
} from './mcp-servers-import'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const MCP_SERVER_AGENT_FILE_METHODS = [
  defineMethod({
    name: 'mcpServers.discover',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: McpServerDiscover,
    handler: (_params, context): Promise<RpcResultByMethod['mcpServers.discover']> =>
      onHost(context, async () => ({
        servers: await listAgentMcpServers(agentMcpImportHost(context.runtime))
      }))
  }),
  defineMethod({
    name: 'mcpServers.move',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: McpServerMove,
    handler: (params, context): Promise<RpcResultByMethod['mcpServers.move']> =>
      changeOnHost(context, () => importAgentMcpServer(context, params, moveAgentMcpServer), true)
  }),
  defineMethod({
    name: 'mcpServers.copy',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: McpServerImport,
    handler: (params, context): Promise<RpcResultByMethod['mcpServers.copy']> =>
      changeOnHost(
        context,
        () => importAgentMcpServer(context, params, copyAgentMcpServer),
        'written'
      )
  }),
  defineMethod({
    name: 'mcpServers.agentFiles.allow',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: McpServerAgentFilesAllow,
    handler: (params, context): Promise<RpcResultByMethod['mcpServers.agentFiles.allow']> =>
      changeOnHost(
        context,
        async () => ({ agentFiles: await setMcpAgentFileAllowed(params.agent, params.allowed) }),
        'written'
      )
  })
]
