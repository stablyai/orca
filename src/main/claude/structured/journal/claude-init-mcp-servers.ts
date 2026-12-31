import type { McpServersLine } from '../../../native-chat/agent-session-wire/providers/mcp-servers-line'
import { isRootClaudeFrame } from '../turns/claude-turn-opening'
import { claudeRecord, claudeText } from './claude-structured-item-translation'

/** Claude names every MCP server and its state when a turn's process starts. */
export function observeClaudeInitMcpServers(
  line: McpServersLine,
  message: Record<string, unknown>
): void {
  if (
    message.type !== 'system' ||
    message.subtype !== 'init' ||
    !Array.isArray(message.mcp_servers) ||
    !isRootClaudeFrame(message)
  ) {
    return
  }
  line.report(
    message.mcp_servers.flatMap((entry) => {
      const server = claudeRecord(entry)
      const name = claudeText(server?.name)
      const status = claudeText(server?.status)
      return name && status ? [{ name, status, source: claudeText(server?.source) }] : []
    })
  )
}
