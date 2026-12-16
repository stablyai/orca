import { MCP_APP_MIME_TYPE } from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import type { CodexAppServerConnection } from './codex-app-server-connection-types'

/** The caller owns the bound; null leaves cancellation to its startup signal. */
export async function initializeCodexAppServerConnection(
  connection: CodexAppServerConnection,
  timeoutMs: number | null,
  mcpApps = false
): Promise<unknown> {
  const result = await connection.request(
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
          ...(mcpApps ? { 'io.modelcontextprotocol/ui': { mimeTypes: [MCP_APP_MIME_TYPE] } } : {})
        }
      }
    },
    { timeoutMs }
  )
  connection.notify('initialized')
  return result
}
