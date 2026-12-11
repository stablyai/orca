// Reads enabled HTTP/SSE MCP servers from Antigravity's `config/mcp_config.json` so an older
// `agy acp` preloads them at session open; 1.5.25 gave sign-in config entries 0 tools (#58972).
import type { McpServer } from '../acp/generated/acp-protocol.generated'
import type { AcpOwnMcpServersLoader } from '../acp/launch/acp-launch-contract'
import { acpMcpServer } from '../acp/launch/acp-mcp-server'
import { readAgentConfigText } from '../mcp-servers/agent-configs/agent-config-file-write'
import { agentMcpConfigLocations } from '../mcp-servers/agent-configs/agent-mcp-config-locations'
import { parseAgentMcpConfigText } from '../mcp-servers/agent-configs/agent-mcp-config-read'
import { hasMcpEntryToolRestriction } from '../../shared/mcp/agent-mcp-bridge-entry'
import { hasReachedAppVersion } from '../../shared/app-lifecycle/identity/app-version'
import { antigravityUserHome } from './antigravity-chat-user-skills'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parseStringHeaders(value: unknown): Record<string, string> | undefined | null {
  if (value === undefined || value === null) {
    return undefined
  }
  if (!isRecord(value)) {
    return null
  }
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string') {
      return null
    }
    out[key] = item
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function parseHttpMcpEntry(name: string, raw: unknown): McpServer | null {
  if (!name.trim() || !isRecord(raw) || raw.disabled === true || raw.enabled === false) {
    return null
  }
  // Never forward an unfiltered session copy that would re-enable user-restricted tools.
  if (hasMcpEntryToolRestriction(raw)) {
    return null
  }
  if (typeof raw.command === 'string' && raw.command.trim().length > 0) {
    return null
  }
  const rawType =
    typeof raw.type === 'string'
      ? raw.type
      : typeof raw.transport === 'string'
        ? raw.transport
        : undefined
  let transport: 'http' | 'sse'
  if (rawType === 'sse') {
    transport = 'sse'
  } else if (rawType === undefined || rawType === 'http' || rawType === 'streamable-http') {
    transport = 'http'
  } else {
    return null
  }
  const rawUrl = [raw.url, raw.serverUrl]
    .find(
      (candidate): candidate is string =>
        typeof candidate === 'string' && candidate.trim().length > 0
    )
    ?.trim()
  if (!rawUrl) {
    return null
  }
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
  } catch {
    return null
  }
  const headers = parseStringHeaders(raw.headers)
  if (headers === null) {
    return null
  }
  return acpMcpServer({ name, url: rawUrl, transport, ...(headers ? { headers } : {}) })
}

export async function readAntigravityOwnHttpMcpServersForEnv(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): Promise<McpServer[]> {
  const [location] = await agentMcpConfigLocations('antigravity', {
    homeDir: antigravityUserHome(env, platform),
    env,
    platform,
    forLaunch: true
  })
  if (!location) {
    return []
  }
  let text: string | null
  try {
    text = await readAgentConfigText(location.path, { recoverHeld: true })
  } catch (error) {
    console.warn(`[antigravity] Couldn't read ${location.path}:`, error)
    return []
  }
  if (text === null) {
    return []
  }
  const parsed = parseAgentMcpConfigText(text, location.format)
  if (!parsed) {
    console.warn(`[antigravity] ${location.path} doesn't parse; its MCP servers aren't forwarded`)
    return []
  }
  if (parsed.mcpServers === undefined) {
    return []
  }
  if (!isRecord(parsed.mcpServers)) {
    console.warn(
      `[antigravity] ${location.path} has a non-object mcpServers; its MCP servers aren't forwarded`
    )
    return []
  }
  const servers: McpServer[] = []
  for (const [name, raw] of Object.entries(parsed.mcpServers)) {
    const server = parseHttpMcpEntry(name, raw)
    if (server) {
      servers.push(server)
    }
  }
  return servers
}

// From 1.5.26 `agy acp` loads its own HTTP servers with their stored OAuth tokens (seen with
// an OAuth-protected server) and keeps a forwarded same-named server as a second, renamed copy
// (#60782).
const AGY_LOADS_OWN_HTTP_MCP_SERVERS = '1.5.26'

export const readAntigravityOwnHttpMcpServers: AcpOwnMcpServersLoader = async ({ env, version }) =>
  version !== null && hasReachedAppVersion(version, AGY_LOADS_OWN_HTTP_MCP_SERVERS)
    ? []
    : readAntigravityOwnHttpMcpServersForEnv(env)
