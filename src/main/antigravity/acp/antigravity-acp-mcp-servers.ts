// Scopes Orca-delivered Antigravity ACP MCP servers to unique names per bot/config so concurrent
// sessions on the shared `agy acp` process never collide on un-suffixed global names, and wraps
// direct stdio servers behind `orca mcp stdio-bridge` so Windows `.cmd` and Unix launchers stay safe.
import { createHash } from 'node:crypto'
import { access } from 'node:fs/promises'
import type { McpServer } from '../../acp/generated/acp-protocol.generated'
import { hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { thisAppOrcaCliLauncher } from '../../cli/launchers/this-app-orca-cli-launcher'
import { cmdShimArguments } from '../../windows/windows-cmd-shim-command'
import { relayToolPath } from '../../bots/tool-relay/bot-tool-relay-grants'
import { isStdioMcpServer } from '../../acp/launch/acp-mcp-server'

const STDIO_BRIDGE_ARGS = ['mcp', 'stdio-bridge'] as const
const MCP_STDIO_TARGET_ENV = 'ORCA_MCP_STDIO_TARGET'
/** Keep each env entry well below Linux's 128 KiB `MAX_ARG_STRLEN` (and cmd.exe's 8,191-char limit). */
const MAX_ENV_CHUNK_BYTES = 64 * 1024
const MAX_CMD_ENV_CHUNK_BYTES = 4_096
const MAX_SCOPED_NAME_LENGTH = 64
const SCOPE_SUFFIX_LENGTH = 8
const MAX_SCOPED_PREFIX_LENGTH = MAX_SCOPED_NAME_LENGTH - SCOPE_SUFFIX_LENGTH - 1

const utf8Bytes = (cp: number): number => (cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4)

/** Splits `payload` into env entries each strictly <= `maxChunkBytes` UTF-8 bytes without splitting surrogates. */
function encodeStdioTargetEnv(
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

const isUrlServer = (server: McpServer): server is Extract<McpServer, { type: 'http' | 'sse' }> =>
  'type' in server && (server.type === 'http' || server.type === 'sse')

function comparePairs(a: readonly [string, string], b: readonly [string, string]): number {
  return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0
}

function loopbackRelayPath(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (
      parsed.protocol !== 'http:' ||
      (parsed.hostname !== '127.0.0.1' &&
        parsed.hostname !== 'localhost' &&
        parsed.hostname !== '[::1]')
    ) {
      return null
    }
    const pathAndQuery = `${parsed.pathname}${parsed.search}`
    return relayToolPath(pathAndQuery) ? pathAndQuery : null
  } catch {
    return null
  }
}

/** Stable config identity for scoping: excludes ephemeral loopback relay port and bearer token. */
function stableAntigravityMcpIdentity(server: McpServer): unknown {
  if (isStdioMcpServer(server)) {
    return {
      kind: 'stdio',
      command: server.command,
      args: server.args,
      env: server.env.map(({ name, value }): [string, string] => [name, value]).sort(comparePairs)
    }
  }
  if (!isUrlServer(server)) {
    return { kind: 'acp', serverId: server.serverId }
  }
  const relayPath = loopbackRelayPath(server.url)
  const hasAuthorization = server.headers.some((h) => h.name.toLowerCase() === 'authorization')
  if (relayPath !== null && hasAuthorization) {
    return {
      kind: server.type,
      relayPath,
      headers: server.headers
        .filter((h) => h.name.toLowerCase() !== 'authorization')
        .map(({ name, value }): [string, string] => [name.toLowerCase(), value])
        .sort(comparePairs)
    }
  }
  return {
    kind: server.type,
    url: server.url,
    headers: server.headers
      .map(({ name, value }): [string, string] => [name.toLowerCase(), value])
      .sort(comparePairs)
  }
}

/** Deterministic scoped MCP server name for shared Antigravity ACP servers (always suffixed). */
export function scopeAntigravityAcpMcpServerName(
  server: McpServer,
  scope: { botId: string | null }
): string {
  const scopeKey = scope.botId ? `bot:${scope.botId}` : 'host'
  const hash = createHash('sha256')
    .update(JSON.stringify([scopeKey, server.name, stableAntigravityMcpIdentity(server)]))
    .digest('hex')
    .slice(0, SCOPE_SUFFIX_LENGTH)
  // Keep space for the full mcp_<server>_get_tool_schema name and identify wrapped approvals.
  if (
    isStdioMcpServer(server) &&
    server.env.some(({ name }) => name === 'ORCA_USER_DATA_PATH') &&
    server.args.some((arg, index) => arg === 'mcp' && server.args[index + 1] === 'connect')
  ) {
    const suffix = `_od_${hash}`
    const available = MAX_SCOPED_NAME_LENGTH - 'mcp__get_tool_schema'.length - suffix.length
    return `${server.name.slice(0, available)}${suffix}`
  }
  const prefix =
    server.name.length > MAX_SCOPED_PREFIX_LENGTH
      ? server.name.slice(0, MAX_SCOPED_PREFIX_LENGTH)
      : server.name
  return `${prefix}_${hash}`
}

/** Scopes every Antigravity ACP MCP server name; leaves other agents untouched. */
export function scopeAntigravityAcpMcpServers(
  agent: string,
  servers: readonly McpServer[],
  scope: { botId: string | null }
): readonly McpServer[] {
  if (agent !== 'antigravity' || servers.length === 0) {
    return servers
  }
  return servers.map((server) => ({
    ...server,
    name: scopeAntigravityAcpMcpServerName(server, scope)
  }))
}

/** Scopes all Antigravity ACP MCP servers and wraps stdio entries behind `orca mcp stdio-bridge`. */
export async function wrapAntigravityAcpMcpServers(
  agent: string,
  servers: readonly McpServer[],
  dataDirectory: string,
  options: { launcher?: string | null; platform?: NodeJS.Platform; botId?: string | null } = {}
): Promise<readonly McpServer[]> {
  if (agent !== 'antigravity' || servers.length === 0) {
    return servers
  }
  const scoped = scopeAntigravityAcpMcpServers(agent, servers, { botId: options.botId ?? null })
  if (!scoped.some(isStdioMcpServer)) {
    return scoped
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
    return scoped
  }
  const viaCmd =
    (options.platform ?? process.platform) === 'win32' && /\.(cmd|bat)$/i.test(launcher)
  return scoped.map((server) => {
    if (!isStdioMcpServer(server)) {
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
        ? ['/c', launcher, ...cmdShimArguments(STDIO_BRIDGE_ARGS)]
        : [...STDIO_BRIDGE_ARGS],
      env: encodeStdioTargetEnv(payload, viaCmd ? MAX_CMD_ENV_CHUNK_BYTES : MAX_ENV_CHUNK_BYTES)
    }
  })
}
