import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { MCP_APP_MIME_TYPE } from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import type { CodexAppServerConnection } from './codex-app-server-connection-types'

/** The caller owns the bound; null leaves cancellation to its startup signal. */
export async function initializeCodexAppServerConnection(
  connection: CodexAppServerConnection,
  timeoutMs: number | null,
  mcpApps = false,
  log?: { logger?: StructuredAgentSessionLogger; sessionId: string }
): Promise<unknown> {
  const advertise = mcpApps && !connection.relay?.missingMcpApps
  if (mcpApps && !advertise) {
    log?.logger?.warn(
      'Kept Codex process did not negotiate MCP Apps. Apps will be enabled on the next idle restart.',
      { scope: 'codex-mcp-apps', sessionId: log.sessionId }
    )
  }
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
          ...(advertise ? { 'io.modelcontextprotocol/ui': { mimeTypes: [MCP_APP_MIME_TYPE] } } : {})
        }
      }
    },
    { timeoutMs }
  )
  connection.notify('initialized')
  return result
}
