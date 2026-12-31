import { claudeCustomHeadersCarryCredential } from '../agent-accounts/claude/claude-custom-headers'
import type { CustomCliAgentConfig } from './custom-cli-agents'

/** Marks a launch whose agent may sign in on its own, so its saved record needs no copy of the login. */
export const CUSTOM_CLAUDE_OWN_LOGIN_ENV = 'ORCA_CUSTOM_CLAUDE_OWN_LOGIN'

const OWN_CLAUDE_LOGIN_ENV = new Set([
  'CLAUDE_CONFIG_DIR',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  // System default runs on it, but a saved account's launch drops it, so a move would change the login.
  'CLAUDE_CODE_OAUTH_TOKEN',
  CUSTOM_CLAUDE_OWN_LOGIN_ENV
])
const OTHER_CLAUDE_PROVIDER_ENV = new Set([
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD'
])

const CLAUDE_EXECUTABLE_RE = /(?:^|[\\/])claude(?:\.(?:exe|cmd|bat|ps1))?$/i

export function envNamesOwnClaudeLogin(env: Record<string, string> | null | undefined): boolean {
  return Object.entries(env ?? {}).some(([key, value]) => {
    // Any case, as on Windows; elsewhere Claude ignores other spellings, which nobody sets.
    const name = key.toUpperCase()
    return (
      // Even an empty value selects another credential store.
      name === 'CLAUDE_SECURESTORAGE_CONFIG_DIR' ||
      (name === 'ANTHROPIC_CUSTOM_HEADERS' && claudeCustomHeadersCarryCredential(value)) ||
      (OWN_CLAUDE_LOGIN_ENV.has(name) && value.trim() !== '') ||
      (OTHER_CLAUDE_PROVIDER_ENV.has(name) && /^(?:1|true|yes|on)$/i.test(value.trim()))
    )
  })
}

/** Whether an agent configured this way may use a login of its own instead of the selected Claude account. */
export function configKeepsOwnClaudeLogin(
  config: Pick<CustomCliAgentConfig, 'command' | 'args' | 'env' | 'hookPreset'>
): boolean {
  return (
    // A wrapper script or a settings file may sign in on its own, which Settings can't show.
    (config.hookPreset === 'claude-hooks' &&
      (!CLAUDE_EXECUTABLE_RE.test(config.command.trim()) ||
        config.args.some((arg) => arg === '--settings' || arg.startsWith('--settings=')))) ||
    envNamesOwnClaudeLogin(config.env)
  )
}
