import { MCP_APP_MIME_TYPE } from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import type { CodexAppServerConnection } from './codex-app-server-connection-types'

/** The caller owns the bound; null leaves cancellation to its startup signal. */
export async function initializeCodexAppServerConnection(
  connection: CodexAppServerConnection,
  timeoutMs: number | null,
  options?: { mcpApps: boolean }
): Promise<unknown> {
  const result = await connection.request(
    'initialize',
    {
      clientInfo: { name: 'orca_desktop', title: 'Orca', version: '0.0.0' },
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
        mcpServerOpenaiFormElicitation: false,
        extensions: {
          // Lets a user thread in Full Access show an MCP server's form instead of Codex declining it.
          'openai/standard-form-input': {},
          // Some servers register UI resources only when the host advertises their MIME type.
          ...(options?.mcpApps
            ? { 'io.modelcontextprotocol/ui': { mimeTypes: [MCP_APP_MIME_TYPE] } }
            : {})
        }
      }
    },
    { timeoutMs }
  )
  connection.notify('initialized')
  return result
}

/** Fires `onInitialized` on `initialized`; returns true when a kept server skips re-sending it. */
export function observeCodexInitialized(
  method: string,
  keptInitialize: unknown,
  onInitialized?: () => void
): boolean {
  if (method !== 'initialized') {
    return false
  }
  onInitialized?.()
  return keptInitialize !== null
}
