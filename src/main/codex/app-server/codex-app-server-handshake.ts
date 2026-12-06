import type { CodexAppServerConnection } from './codex-app-server-connection-types'
import {
  MCP_APP_UI_EXTENSION_ID,
  MCP_APP_VIEW_MIME_TYPE
} from '../../../shared/mcp-apps/mcp-app-protocol'

/** The caller owns the bound; null leaves cancellation to its startup signal. */
export async function initializeCodexAppServerConnection(
  connection: CodexAppServerConnection,
  timeoutMs: number | null
): Promise<void> {
  await connection.request(
    'initialize',
    {
      clientInfo: { name: 'orca_desktop', title: 'Orca', version: '0.0.0' },
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
        mcpServerOpenaiFormElicitation: false,
        // Lets a user thread in Full Access show an MCP server's form instead of Codex declining it.
        extensions: {
          'openai/standard-form-input': {},
          // Tells MCP servers that this host draws MCP App views, so they register their view tools.
          [MCP_APP_UI_EXTENSION_ID]: { mimeTypes: [MCP_APP_VIEW_MIME_TYPE] }
        }
      }
    },
    { timeoutMs }
  )
  connection.notify('initialized')
}
