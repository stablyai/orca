// `orca mcp serve`: Orca itself as an MCP server. Each tool group is its own module of plain tool
// definitions, so this file only connects them to stdio. Stdout carries nothing but the protocol.
import { serveTools } from '../../main/mcp-servers/agent-files/mcp-connect-bridge'
import { readOrcaCliVersion } from '../cli-version'
import type { CommandHandler } from '../dispatch/dispatch'
import { botMcpTools } from './mcp-bot-tools'

export const MCP_SERVE_HANDLERS: Record<string, CommandHandler> = {
  'mcp serve': ({ client }) => serveTools(readOrcaCliVersion() ?? '0.0.0', botMcpTools(client))
}
