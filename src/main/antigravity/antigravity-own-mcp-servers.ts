// Reads enabled HTTP/SSE MCP servers from Antigravity's `config/mcp_config.json` so `agy acp`
// synchronously preloads them during `session/new` instead of racing background config startup.
import { join } from 'node:path'
import type { McpServer } from '../acp/generated/acp-protocol.generated'
import type { AcpOwnMcpServersLoader } from '../acp/launch/acp-launch-contract'
import { acpMcpServer } from '../acp/launch/acp-mcp-server'
import { readAgentConfigText } from '../mcp-servers/agent-configs/agent-config-file-write'
import { parseAgentMcpConfigText } from '../mcp-servers/agent-configs/agent-mcp-config-read'
import { antigravityOrcaHomeFolder } from './antigravity-agy-orca-home'
import { antigravityUserHome } from './antigravity-chat-user-skills'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function readEnvValue(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  platform: NodeJS.Platform
): string | undefined {
  const direct = env[name]?.trim()
  if (direct || platform !== 'win32') {
    return direct || undefined
  }
  const upper = name.toUpperCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === upper) {
      const trimmed = value?.trim()
      if (trimmed) {
        return trimmed
      }
    }
  }
  return undefined
}

function antigravityMcpConfigPath(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): string {
  const geminiHome = readEnvValue(env, 'GEMINI_HOME', platform)
  const chatHome =
    geminiHome && antigravityOrcaHomeFolder({ variable: 'GEMINI_HOME', path: geminiHome })
      ? geminiHome
      : undefined
  if (chatHome) {
    return join(chatHome, 'config', 'mcp_config.json')
  }
  let userHome: string
  if (platform === 'win32') {
    const profile = readEnvValue(env, 'USERPROFILE', platform)
    const drive = readEnvValue(env, 'HOMEDRIVE', platform)
    const homePath = readEnvValue(env, 'HOMEPATH', platform)
    userHome =
      profile ?? (drive && homePath ? `${drive}${homePath}` : antigravityUserHome(env, platform))
  } else {
    userHome = antigravityUserHome(env, platform)
  }
  return join(userHome, '.gemini', 'config', 'mcp_config.json')
}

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
  const rawUrl = [raw.url, raw.serverUrl, raw.server_url]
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

export async function readAntigravityOwnHttpMcpServersForEnv(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): Promise<McpServer[]> {
  const path = antigravityMcpConfigPath(env, platform)
  const text = await readAgentConfigText(path, { recoverHeld: true }).catch(() => null)
  if (text === null) {
    return []
  }
  const parsed = parseAgentMcpConfigText(text, 'json')
  if (!parsed || !isRecord(parsed.mcpServers)) {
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

export const readAntigravityOwnHttpMcpServers: AcpOwnMcpServersLoader = ({ env }) =>
  readAntigravityOwnHttpMcpServersForEnv(env)
