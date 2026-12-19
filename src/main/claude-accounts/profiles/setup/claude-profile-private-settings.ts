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
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
  'CLAUDE_CODE_SKIP_VERTEX_AUTH',
  'CLAUDE_CODE_SKIP_FOUNDRY_AUTH',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_PROFILE',
  'AWS_DEFAULT_PROFILE',
  'AWS_DEFAULT_REGION',
  'AWS_REGION',
  'AWS_CONFIG_FILE',
  'AWS_SHARED_CREDENTIALS_FILE',
  'AWS_ROLE_ARN',
  'AWS_WEB_IDENTITY_TOKEN_FILE',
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
  'GOOGLE_CLOUD_QUOTA_PROJECT',
  'AZURE_CLIENT_ID',
  'AZURE_CLIENT_SECRET',
  'AZURE_TENANT_ID',
  'AZURE_FEDERATED_TOKEN_FILE'
])

const PRIVATE_ENV_PREFIXES = [
  'CLAUDE_CODE_OAUTH_',
  'ANTHROPIC_BEDROCK_',
  'ANTHROPIC_VERTEX_',
  'ANTHROPIC_FOUNDRY_',
  'AWS_ENDPOINT_URL',
  'VERTEX_REGION_'
]

function isPrivateEnvEntry(name: string): boolean {
  const key = name.toUpperCase()
  return PRIVATE_ENV_KEYS.has(key) || PRIVATE_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))
}

export function isPrivateSetting(key: string): boolean {
  return PRIVATE_SETTINGS_KEYS.has(key.toLowerCase()) || isPrivateEnvEntry(key)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function privateClaudeEnv(value: unknown): Record<string, unknown> {
  return isRecord(value)
    ? Object.fromEntries(Object.entries(value).filter(([name]) => isPrivateEnvEntry(name)))
    : {}
}

export function selectSharedSettings(source: Record<string, unknown>): Record<string, unknown> {
  const shared = { ...source }
  for (const [key, value] of Object.entries(source)) {
    if (isPrivateSetting(key)) {
      delete shared[key]
    } else if (key.toLowerCase() === 'env') {
      if (
        !isRecord(value) ||
        Object.entries(value).some(
          ([name, entry]) => !name || /[=\0]/.test(name) || typeof entry !== 'string'
        )
      ) {
        throw new ClaudeProfileSurfaceError('unreadable', 'Invalid Claude settings environment')
      }
      const entries = Object.entries(value).filter(([name]) => !isPrivateEnvEntry(name))
      if (entries.length || !Object.keys(value).length) {
        shared[key] = Object.fromEntries(entries)
      } else {
        delete shared[key]
      }
    } else if (key === 'mcpServers' && isRecord(value)) {
      shared[key] = Object.fromEntries(
        Object.entries(value).map(([name, server]) => [
          name,
          isRecord(server) ? selectSharedSettings(server) : server
        ])
      )
    }
  }
  return shared
}
