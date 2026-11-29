import {
  McpServerAttest,
  McpServerConnect
} from '../../../../shared/rpc-contract/mcp-servers-params'
import { mcpServerConnection } from '../../../mcp-servers/mcp-server-connection'
import { McpServersError } from '../../../mcp-servers/mcp-servers-error'
import { defineMethod, notShared } from '../core'
import { onHost } from './mcp-servers-host-write'

export const MCP_SERVER_CONNECT_METHODS = [
  defineMethod({
    // Loopback TCP proof of the calling CLI's kernel-owned PID for bare-env `mcpServers.connect`.
    name: 'mcpServers.attest',
    ...notShared('workspace'),
    params: McpServerAttest,
    handler: async (_params, context) => {
      if (context.pairedDeviceId !== undefined) {
        throw new McpServersError(
          'mcp_server_not_for_caller',
          'Only agents on this host connect to its MCP servers.'
        )
      }
      return context.runtime.issueMcpCallerAttestation()
    }
  }),
  defineMethod({
    // `orca mcp connect` in Grok's, Cursor's and Droid's own MCP files. The answer carries the
    // relay token or a command's secret env, so this host's own CLI is the only caller it serves.
    name: 'mcpServers.connect',
    ...notShared('workspace'),
    params: McpServerConnect,
    handler: (params, context) =>
      onHost(context, () =>
        mcpServerConnection(context.runtime, {
          ...params,
          ...(context.pairedDeviceId !== undefined
            ? { pairedDeviceId: context.pairedDeviceId }
            : {})
        })
      )
  })
]
