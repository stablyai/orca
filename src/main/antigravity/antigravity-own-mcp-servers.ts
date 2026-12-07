// Reads enabled HTTP/SSE MCP servers from Antigravity's `config/mcp_config.json` so `agy acp`
// preloads them at session open instead of dropping auth-requiring config entries.
import type { McpServer } from '../acp/generated/acp-protocol.generated'
import type { AcpOwnMcpServersLoader } from '../acp/launch/acp-launch-contract'
import { acpMcpServer } from '../acp/launch/acp-mcp-server'
import { readAgentConfigText } from '../mcp-servers/agent-configs/agent-config-file-write'
import { agentMcpConfigLocations } from '../mcp-servers/agent-configs/agent-mcp-config-locations'
import { parseAgentMcpConfigText } from '../mcp-servers/agent-configs/agent-mcp-config-read'
import { antigravityUserHome } from './antigravity-chat-user-skills'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function stringHeaders(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') {
      out[key] = item
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function parseHttpMcpEntry(name: string, raw: unknown): McpServer | null {
  if (!name.trim() || !isRecord(raw) || raw.disabled === true || raw.enabled === false) {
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
  const headers = stringHeaders(raw.headers)
  return acpMcpServer({ name, url: rawUrl, transport, ...(headers ? { headers } : {}) })
}

/** Returns `[]` when the config file is absent, or `null` when it cannot be read or parsed. */
export async function readAntigravityOwnHttpMcpServersForEnv(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): Promise<McpServer[] | null> {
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
    return null
  }
  if (text === null) {
    return []
  }
  const parsed = parseAgentMcpConfigText(text, location.format)
  if (!parsed) {
    console.warn(`[antigravity] ${location.path} doesn't parse; its MCP servers aren't forwarded`)
    return null
  }
  if (parsed.mcpServers === undefined) {
    return []
  }
  if (!isRecord(parsed.mcpServers)) {
    console.warn(
      `[antigravity] ${location.path} has a non-object mcpServers; its MCP servers aren't forwarded`
    )
    return null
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

export const readAntigravityOwnHttpMcpServers: AcpOwnMcpServersLoader = ({ env }) =>
  readAntigravityOwnHttpMcpServersForEnv(env)
