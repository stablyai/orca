// Reads one server of this computer's MCP list for publishing to Orca Cloud (cloud-mcp-publish.ts). Saved
// header values are opened only when the publish asks for them, after the person agreed.
import { readBotToolCredential, readBotToolOAuth } from '../../bots/bot-tool-credentials'
import { readHostEntries } from '../../mcp-servers/mcp-host-list'
import { mcpHostListFolder } from '../../mcp-servers/mcp-host-list-folder'
import { mcpServerSettingsOf } from '../../mcp-servers/mcp-host-list-launch'
import { HostedEnvironmentRequestError } from '../environments/hosted-environment-http'
import type { LocalMcpServer } from './cloud-mcp-publish'

export async function readLocalMcpServer(
  id: string,
  folder = mcpHostListFolder()
): Promise<LocalMcpServer> {
  const { entries } = await readHostEntries(folder)
  const entry = entries.find((candidate) => candidate.id === id)
  if (!entry) {
    throw new HostedEnvironmentRequestError(
      'not_found',
      'server_gone',
      'This server is no longer on this computer.'
    )
  }
  const { server } = entry
  const credential = 'url' in server ? server.credential : undefined
  return {
    server,
    agentsOff: mcpServerSettingsOf(entry.extras).agentsOff,
    signedIn: credential ? readBotToolOAuth(folder, credential) !== null : false,
    savedHeaders: () => {
      if (!('url' in server)) {
        return {}
      }
      const saved = credential ? readBotToolCredential(folder, credential) : null
      if (saved?.source) {
        // Filled per call from a source on this computer: there is no fixed value to send.
        throw new HostedEnvironmentRequestError(
          'invalid_request',
          'values_from_source',
          'values_from_source'
        )
      }
      return { ...server.headers, ...saved?.headers }
    }
  }
}
