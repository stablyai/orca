import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { EngineClient } from '../contracts'
import { createMcpServer } from './server'

/** Serves over stdio until the MCP client disconnects. stdout belongs to the protocol. */
export async function serveMcp(client: EngineClient): Promise<void> {
  const server = createMcpServer(client)
  const closed = new Promise<void>((resolve) => {
    server.server.onclose = resolve
    // The stdio transport does not notice the end of its input by itself.
    process.stdin.once('end', () => void server.close())
  })
  await server.connect(new StdioServerTransport())
  await closed
}
