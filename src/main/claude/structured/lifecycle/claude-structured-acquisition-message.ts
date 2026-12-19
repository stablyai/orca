import { CLAUDE_AUTH_ENV_VARS } from '../../../claude-accounts/runtime-auth/environment'

/** Billing that bypasses Claude's account subscription windows. */
export const CLAUDE_NON_SUBSCRIPTION_ENV = [
  ...CLAUDE_AUTH_ENV_VARS,
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX'
] as const
