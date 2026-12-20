/** Sensitive bot/connector token env vars scrubbed from deliver-only precheck scripts (#70732). */
export const BOT_PRECHECK_SCRUBBED_ENV_KEYS = [
  'ORCA_BOT_TOKEN',
  'ORCA_AGENT_SESSION_SPAWN_TOKEN',
  'ORCA_AUTH_TOKEN',
  'ORCA_HOOK_TOKEN',
  'ORCA_CONNECTOR_TOKEN',
  'SLACK_TOKEN',
  'SLACK_BOT_TOKEN',
  'SLACK_USER_TOKEN',
  'SLACK_APP_TOKEN'
] as const

export function buildPrecheckEnv(
  baseEnv: NodeJS.ProcessEnv,
  scrubBotTokens: boolean,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  if (!scrubBotTokens) {
    return baseEnv
  }
  const caseInsensitive = platform === 'win32'
  const blocked = new Set<string>(
    BOT_PRECHECK_SCRUBBED_ENV_KEYS.map((key) => (caseInsensitive ? key.toUpperCase() : key))
  )
  const clean: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    const normalized = caseInsensitive ? key.toUpperCase() : key
    if (!blocked.has(normalized)) {
      clean[key] = value
    }
  }
  return clean
}
