// A Custom server paste, read on the host so clients don't ship the parser: a URL, a start command,
// an mcpServers block or `claude/codex mcp add` lines, for this host's platform. A paste naming no
// server throws in words the client shows, as bots.tools.add's paste does.
import { parseMcpServersPaste } from '#shared/bot-tool-paste'
import { freeBotToolName, type BotToolServer } from '#shared/bot-tools'
import { redactedBotToolDetail } from '../bots/tools/bot-tool-redaction'

/** The servers a paste names; a single one takes the name the client gave it. */
export function mcpServersOfPaste(
  source: string,
  name?: string,
  onLeftOut?: (name: string) => void,
  onNameMade?: (server: BotToolServer) => void
): BotToolServer[] {
  const servers = parseMcpServersPaste(source, process.platform, undefined, onLeftOut, onNameMade)
  return name !== undefined && servers.length === 1 ? [{ ...servers[0], name }] : servers
}

export type PreviewedMcpServer = {
  name: string
  transport: 'http' | 'command'
  detail: string
}

/** What a Custom server paste names, under the names Add would keep, with credentials redacted. */
export function previewMcpServersPaste(
  source: string,
  takenNames: Iterable<string>
): PreviewedMcpServer[] {
  const taken = new Set(takenNames)
  return mcpServersOfPaste(source).map((server) => {
    const name = freeBotToolName(server.name, taken)
    taken.add(name)
    return {
      name,
      transport: 'url' in server ? 'http' : 'command',
      detail: redactedBotToolDetail(server)
    }
  })
}
