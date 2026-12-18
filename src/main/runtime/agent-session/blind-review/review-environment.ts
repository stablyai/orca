import type { NativeReview } from '../../../../shared/rpc-contract/agent-blind-review-params'

// Copy only launch essentials and the selected provider's connection settings.
// In particular, omit all Orca channels, chat stamps, team flags and project variables.
const hostKeys = new Set([
  'HOME',
  'USER',
  'LOGNAME',
  'PATH',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TMP',
  'TEMP',
  'TMPDIR',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'LOCALAPPDATA',
  'APPDATA',
  'SYSTEMROOT',
  'WINDIR',
  'PATHEXT',
  'COMSPEC',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR'
])
const connectionKeys = {
  codex:
    /^(?:CODEX_API_KEY|OPENAI_(?:API_KEY|BASE_URL|ORGANIZATION|PROJECT)|AZURE_OPENAI_(?:API_KEY|ENDPOINT))$/,
  claude:
    /^(?:CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_(?:API_KEY|BASE_URL|AUTH_TOKEN|CUSTOM_HEADERS))$/
}

function usesCloudAccount(base: NodeJS.ProcessEnv, name: string): boolean {
  return Boolean(
    (base.CLAUDE_CODE_USE_BEDROCK &&
      /^(?:AWS_|ANTHROPIC_BEDROCK_|CLAUDE_CODE_(?:USE|SKIP)_BEDROCK)/.test(name)) ||
    (base.CLAUDE_CODE_USE_VERTEX &&
      /^(?:GOOGLE_APPLICATION_CREDENTIALS|CLOUD_ML_REGION|ANTHROPIC_VERTEX_|CLAUDE_CODE_(?:USE|SKIP)_VERTEX)/.test(
        name
      )) ||
    (base.CLAUDE_CODE_USE_FOUNDRY &&
      /^(?:AZURE_|ANTHROPIC_FOUNDRY_|CLAUDE_CODE_(?:USE|SKIP)_FOUNDRY)/.test(name))
  )
}

export function reviewEnvironment(
  agent: NativeReview['agent'],
  base: NodeJS.ProcessEnv,
  cwd: string
): Record<string, string> {
  const env: Record<string, string> = { PWD: cwd }
  for (const [key, value] of Object.entries(base)) {
    const name = key.toUpperCase()
    if (
      value !== undefined &&
      (hostKeys.has(name) ||
        connectionKeys[agent].test(name) ||
        (agent === 'claude' && usesCloudAccount(base, name)))
    ) {
      env[key] = value
    }
  }
  return env
}
