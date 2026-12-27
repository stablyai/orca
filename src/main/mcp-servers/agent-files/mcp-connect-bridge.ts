// `orca mcp connect`'s stdio side: the agent starts it as an MCP server and it becomes the host's
// server (its HTTP address, through Orca's relay when Orca holds the sign-in, or its command). A
// server that's off for the session answers as one with no tools and stays up, so the agent never
// shows it failing. Each message is forwarded as it arrives: the agent's stdio may cross WSL interop.
import type { McpServerConnection } from '../../../shared/mcp-servers/mcp-servers'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { HttpBridge, type Connect } from './mcp-http-bridge'
import { waitForShutdown } from './mcp-http-bridge-protocol'
import { answerWithNoTools } from './mcp-no-tools-server'

export { HttpBridge } from './mcp-http-bridge'

const STDIO_MAX_BUFFER_BYTES = 64 * 1024 * 1024

type CommandConnection = Extract<McpServerConnection, { command: string }>
export type RunMcpCommand = (
  connection: CommandConnection,
  cwd: string,
  options?: { normalizeForAntigravity?: boolean }
) => Promise<number>

/** Bridges until the agent closes stdin (or the command ends); resolves to the exit code. */
export async function bridgeMcpServer(
  connect: Connect,
  version: string,
  runCommand: RunMcpCommand,
  cwd = process.cwd(),
  options: { normalizeForAntigravity?: boolean } = {}
): Promise<number> {
  const connection = await connect()
  if (!connection.on) {
    await serveNoTools(version)
    return 0
  }
  if ('command' in connection) {
    return await runCommand(connection, cwd, options)
  }
  const bridge = new HttpBridge(
    new StdioServerTransport(process.stdin, process.stdout, {
      maxBufferSize: STDIO_MAX_BUFFER_BYTES
    }),
    connection,
    connect,
    undefined,
    undefined,
    options.normalizeForAntigravity === true
  )
  await bridge.run()
  return 0
}

export async function serveNoTools(version: string): Promise<void> {
  const stdio = new StdioServerTransport(process.stdin, process.stdout, {
    maxBufferSize: STDIO_MAX_BUFFER_BYTES
  })
  answerWithNoTools(stdio, version)
  const ended = waitForShutdown()
  await stdio.start()
  await ended
  await stdio.close()
}
