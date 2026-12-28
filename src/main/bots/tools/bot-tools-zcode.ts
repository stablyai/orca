// ZCode's `session/create` and `session/resume` accept strict `mcpServers` over stdin,
// bypassing workspace trust so bot-owned tools reach only that session.
import type { BotToolServer } from '#shared/bot-tools'
import type { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'

type KeyValuePair = { name: string; value: string }

export type ZcodeSessionMcpServer =
  | { name: string; command: string; args: string[]; env: KeyValuePair[]; alwaysLoad?: boolean }
  | {
      type: 'http' | 'sse'
      name: string
      url: string
      headers: KeyValuePair[]
      alwaysLoad?: boolean
    }

const toPairs = (record: Readonly<Record<string, string>> | undefined): KeyValuePair[] =>
  Object.entries(record ?? {}).map(([name, value]) => ({ name, value }))

export function zcodeSessionMcpServer(server: BotToolServer): ZcodeSessionMcpServer {
  return 'url' in server
    ? {
        type: server.transport ?? 'http',
        name: server.name,
        url: server.url,
        headers: toPairs(server.headers),
        alwaysLoad: true
      }
    : {
        name: server.name,
        command: server.command,
        args: [...server.args],
        env: toPairs(server.env),
        alwaysLoad: true
      }
}

export function zcodeBotMcpServers(tools: SessionMcpTools): ZcodeSessionMcpServer[] {
  return tools.servers.map(zcodeSessionMcpServer)
}
