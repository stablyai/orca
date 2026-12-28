// mcpServers.previewPaste: what a Custom server paste names, under the names Add would keep, so a
// client shows "Found 2 servers" and then sends the text itself to mcpServers.add.
import { McpServerPreviewPaste } from '#shared/rpc-contract/mcp-servers-params'
import { readHostEntries } from '../../../../mcp-servers/mcp-host-list'
import { mcpHostListFolder } from '../../../../mcp-servers/mcp-host-list-folder'
import { previewMcpServersPaste } from '../../../../mcp-servers/mcp-server-paste'
import { defineMethod } from '../../core'
import { onHost } from './mcp-servers'

export const MCP_SERVER_PASTE_METHODS = [
  defineMethod({
    name: 'mcpServers.previewPaste',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: McpServerPreviewPaste,
    handler: (params, context) =>
      onHost(context, async () => {
        // The names Add would keep: a taken one becomes name-2, as a paste's does.
        const taken = (await readHostEntries(mcpHostListFolder())).entries.map(
          (entry) => entry.server.name
        )
        return { servers: previewMcpServersPaste(params.source, taken) }
      })
  })
]
