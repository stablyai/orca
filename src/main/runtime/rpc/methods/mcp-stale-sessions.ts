import { McpServerSessions } from '../../../../shared/rpc-contract/mcp-servers-params'
import { defineMethod, notShared } from '../core'

export const MCP_STALE_SESSIONS_METHOD = defineMethod({
  name: 'mcpServers.sessions.stale',
  // Terminals that outlived the host's restart count only once it has taken them back.
  requires: ['unshownPlacement'],
  ...notShared('workspace'),
  params: McpServerSessions,
  handler: (_params, { runtime }) => runtime.mcpStaleTerminals.count()
})
