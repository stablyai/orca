import { CLAUDE_AUTH_ENV_VARS } from '../../../claude-accounts/runtime-auth/environment'

/** Billing that bypasses Claude's account subscription windows. */
export const CLAUDE_NON_SUBSCRIPTION_ENV = [
  ...CLAUDE_AUTH_ENV_VARS,
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD'
] as const

/** Claude turns a CLAUDE_CODE_USE_* switch on only for these values; other names count once set. */
export function isNonSubscriptionEnvInUse(name: string, value: unknown): boolean {
  const text = String(value ?? '').trim()
  return name.startsWith('CLAUDE_CODE_USE_')
    ? ['1', 'true', 'yes', 'on'].includes(text.toLowerCase())
    : text !== ''
}
