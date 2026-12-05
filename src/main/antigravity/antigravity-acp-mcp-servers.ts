// Wraps direct stdio MCP servers passed to `agy acp` behind `orca mcp stdio-bridge`, carrying the
// target command, args and env in `ORCA_MCP_STDIO_TARGET` so Windows `.cmd` launchers never parse
// user arguments and Unix CLI launchers never strip target `NODE_OPTIONS` / `BUN_OPTIONS`.
import { access } from 'node:fs/promises'
import type { McpServer } from '../acp/generated/acp-protocol.generated'
import { hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { thisAppOrcaCliLauncher } from '../cli/launchers/this-app-orca-cli-launcher'
import { cmdShimArgument } from '../bots/bot-tools-claude'

const STDIO_BRIDGE_ARGS = ['mcp', 'stdio-bridge'] as const
const MCP_STDIO_TARGET_ENV = 'ORCA_MCP_STDIO_TARGET'
/** Keep each env entry well below Linux's 128 KiB `MAX_ARG_STRLEN` (and cmd.exe's 8,191-char limit). */
const MAX_ENV_CHUNK_BYTES = 64 * 1024
const MAX_CMD_ENV_CHUNK_BYTES = 4_096

const utf8Bytes = (cp: number): number => (cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4)

/** Splits `payload` into env entries each strictly <= `maxChunkBytes` UTF-8 bytes without splitting surrogates. */
export function encodeStdioTargetEnv(
  payload: string,
  maxChunkBytes = MAX_ENV_CHUNK_BYTES
): { name: string; value: string }[] {
  if (Buffer.byteLength(payload, 'utf8') <= maxChunkBytes) {
    return [{ name: MCP_STDIO_TARGET_ENV, value: payload }]
  }
  const entries: { name: string; value: string }[] = []
  for (let start = 0, index = 0; start < payload.length; index += 1) {
    let end = start
    let bytes = 0
    while (end < payload.length) {
      const cp = payload.codePointAt(end)!
      const cpBytes = utf8Bytes(cp)
      if (bytes + cpBytes > maxChunkBytes && end > start) {
        break
      }
      bytes += cpBytes
      end += cp > 0xffff ? 2 : 1
    }
    entries.push({ name: `${MCP_STDIO_TARGET_ENV}_${index}`, value: payload.slice(start, end) })
    start = end
  }
  return entries
}

const isStdioServer = (server: McpServer): server is Extract<McpServer, { command: string }> =>
  'command' in server

/** Wraps stdio MCP server entries for Antigravity launches; leaves HTTP servers and other agents untouched. */
export async function wrapAntigravityAcpMcpServers(
  agent: string,
  servers: readonly McpServer[],
  dataDirectory: string,
  options: { launcher?: string | null; platform?: NodeJS.Platform } = {}
): Promise<readonly McpServer[]> {
  if (agent !== 'antigravity' || !servers.some(isStdioServer)) {
    return servers
  }
  let launcher = options.launcher
  if (launcher === undefined) {
    const candidate = hasAppEnvironment() ? thisAppOrcaCliLauncher(dataDirectory) : null
    launcher =
      candidate &&
      (await access(candidate).then(
        () => true,
        () => false
      ))
        ? candidate
        : null
  }
  if (!launcher) {
    return servers
  }
  const viaCmd =
    (options.platform ?? process.platform) === 'win32' && /\.(cmd|bat)$/i.test(launcher)
  return servers.map((server) => {
    if (!isStdioServer(server)) {
      return server
    }
    const payload = JSON.stringify({
      command: server.command,
      args: server.args,
      env: Object.fromEntries(server.env.map(({ name, value }) => [name, value]))
    })
    return {
      ...server,
      command: viaCmd ? 'cmd' : launcher,
      args: viaCmd
        ? ['/c', launcher, ...STDIO_BRIDGE_ARGS.map(cmdShimArgument)]
        : [...STDIO_BRIDGE_ARGS],
      env: encodeStdioTargetEnv(payload, viaCmd ? MAX_CMD_ENV_CHUNK_BYTES : MAX_ENV_CHUNK_BYTES)
    }
  })
}
