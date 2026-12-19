import { isDeepStrictEqual } from 'node:util'
import { CLAUDE_AUTH_ENV_VARS } from '../../runtime-auth/environment'
import { ClaudeProfileSurfaceError } from '../claude-profile-report'

const PRIVATE_SETTINGS_KEYS = new Set(
  [
    'apiKeyHelper',
    'awsAuthRefresh',
    'awsCredentialExport',
    'gcpAuthRefresh',
    'otelHeadersHelper',
    'forceLoginMethod',
    'forceLoginOrgUUID'
  ].map((key) => key.toLowerCase())
)

const PRIVATE_ENV_KEYS: ReadonlySet<string> = new Set([
  ...CLAUDE_AUTH_ENV_VARS,
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_CUSTOM_HEADERS',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_API_KEY_HELPER_TTL_MS',
  'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST',
  'CLAUDE_CODE_CUSTOM_OAUTH_URL',
  'ANTHROPIC_PROFILE',
  'ANTHROPIC_CONFIG_DIR',
  'ANTHROPIC_FEDERATION_RULE_ID',
  'ANTHROPIC_ORGANIZATION_ID',
  'ANTHROPIC_WORKSPACE_ID',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_VERTEX',
  'ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
  'CLAUDE_CODE_SKIP_VERTEX_AUTH',
  'CLAUDE_CODE_SKIP_FOUNDRY_AUTH',
  'CLAUDE_CODE_CLIENT_CERT',
  'CLAUDE_CODE_CLIENT_KEY',
  'CLAUDE_CODE_CLIENT_KEY_PASSPHRASE',
  'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR',
  'CLAUDE_CODE_SESSION_ACCESS_TOKEN',
  'CLAUDE_CODE_WEBSOCKET_AUTH_FILE_DESCRIPTOR',
  'CLOUD_ML_REGION',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_REGION',
  'GOOGLE_CLOUD_LOCATION',
  'GOOGLE_CLOUD_QUOTA_PROJECT'
])

const PRIVATE_ENV_PREFIXES = [
  'CLAUDE_CODE_OAUTH_',
  'ANTHROPIC_BEDROCK_',
  'ANTHROPIC_VERTEX_',
  'ANTHROPIC_FOUNDRY_',
  'ANTHROPIC_AWS_',
  'ANTHROPIC_GOOGLE_CLOUD_',
  'AWS_',
  'AZURE_',
  'VERTEX_REGION_'
]

function isPrivateEnvEntry(name: string): boolean {
  const key = name.toUpperCase()
  return PRIVATE_ENV_KEYS.has(key) || PRIVATE_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))
}

export function isPrivateSetting(key: string): boolean {
  return PRIVATE_SETTINGS_KEYS.has(key.toLowerCase()) || isPrivateEnvEntry(key)
}

const SHARED_HEADERS = new Set([
  'accept',
  'accept-encoding',
  'accept-language',
  'content-type',
  'user-agent',
  'cache-control',
  'pragma'
])

function isPrivateHeader(name: string): boolean {
  return !SHARED_HEADERS.has(name.toLowerCase())
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function privateClaudeEnv(value: unknown): Record<string, unknown> {
  return isRecord(value)
    ? Object.fromEntries(Object.entries(value).filter(([name]) => isPrivateEnvEntry(name)))
    : {}
}

export function selectSharedSettings(
  source: Record<string, unknown>,
  serverSettings = false
): Record<string, unknown> {
  const shared = { ...source }
  for (const [key, value] of Object.entries(source)) {
    if (isPrivateSetting(key)) {
      delete shared[key]
    } else if (key.toLowerCase() === 'env' || (serverSettings && key === 'headers')) {
      const isPrivate = key === 'headers' ? isPrivateHeader : isPrivateEnvEntry
      if (
        !isRecord(value) ||
        Object.entries(value).some(
          ([name, entry]) => !name || /[=\0]/.test(name) || typeof entry !== 'string'
        )
      ) {
        throw new ClaudeProfileSurfaceError(
          'unreadable',
          'Invalid Claude settings environment or headers'
        )
      }
      const entries = Object.entries(value).filter(([name]) => !isPrivate(name))
      if (entries.length || !Object.keys(value).length) {
        shared[key] = Object.fromEntries(entries)
      } else {
        delete shared[key]
      }
    } else if (key === 'mcpServers') {
      if (!isRecord(value)) {
        throw new ClaudeProfileSurfaceError('unreadable', 'Invalid Claude MCP servers')
      }
      shared[key] = Object.fromEntries(
        Object.entries(value).map(([name, server]) => {
          if (!isRecord(server)) {
            throw new ClaudeProfileSurfaceError('unreadable', 'Invalid Claude MCP server')
          }
          return [name, selectSharedSettings(server, true)]
        })
      )
    }
  }
  return shared
}

export function mergeSharedServers(
  current: unknown,
  shared: Record<string, unknown>
): Record<string, unknown> {
  if (!isRecord(current)) {
    return shared
  }
  const servers = { ...shared }
  for (const [name, server] of Object.entries(shared)) {
    const own = current[name]
    if (!isRecord(own) || !isRecord(server)) {
      continue
    }
    if (typeof server.command !== 'string' && typeof server.url !== 'string') {
      continue
    }
    if (
      !['command', 'args', 'url', 'type'].every((key) => isDeepStrictEqual(own[key], server[key]))
    ) {
      continue
    }
    const merged = { ...server }
    for (const key of ['env', 'headers'] as const) {
      const values = own[key]
      if (!isRecord(values)) {
        continue
      }
      const isPrivate = key === 'headers' ? isPrivateHeader : isPrivateEnvEntry
      const entries = Object.entries(values).filter(([name]) => isPrivate(name))
      if (entries.length) {
        merged[key] = {
          ...(isRecord(server[key]) ? server[key] : {}),
          ...Object.fromEntries(entries)
        }
      }
    }
    servers[name] = merged
  }
  return servers
}
