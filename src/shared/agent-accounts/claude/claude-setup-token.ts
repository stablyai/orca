const DAY_MS = 86_400_000
// `claude setup-token` tokens last one year and report no expiry, so age is all Orca can go by.
const SETUP_TOKEN_LIFETIME_MS = 365 * DAY_MS
const SETUP_TOKEN_REMINDER_MS = 30 * DAY_MS

export const CLAUDE_SETUP_TOKEN_LABEL_MAX_LENGTH = 120
export const CLAUDE_SETUP_TOKEN_MAX_LENGTH = 1024

const RENEW_STEPS =
  'Run `claude setup-token`, then pipe the new token to `orca account add --token-stdin` with the same --label.'

export const CLAUDE_SETUP_TOKEN_RENEW_MESSAGE = `This Claude account uses a setup token, so it has no browser sign-in. If the token expired or was revoked, replace it: ${RENEW_STEPS}`
export const CLAUDE_SETUP_TOKEN_INVALID_MESSAGE =
  'That is not a Claude setup token. Run `claude setup-token` and use the token it prints.'

export function isClaudeSetupToken(value: string): boolean {
  return value.length <= CLAUDE_SETUP_TOKEN_MAX_LENGTH && /^sk-ant-oat[\w-]+$/.test(value)
}

export function claudeSetupTokenAge(
  addedAt: number,
  now = Date.now()
): 'current' | 'expiring' | 'expired' {
  const left = addedAt + SETUP_TOKEN_LIFETIME_MS - now
  return left <= 0 ? 'expired' : left <= SETUP_TOKEN_REMINDER_MS ? 'expiring' : 'current'
}

/** Why an account on a setup token shows no usage: the token cannot read it. */
export function claudeSetupTokenUsageMessage(addedAt: number, now = Date.now()): string {
  switch (claudeSetupTokenAge(addedAt, now)) {
    case 'expired':
      return `This Claude setup token is over a year old and has likely expired. ${RENEW_STEPS}`
    case 'expiring':
      return `This Claude setup token expires within 30 days. ${RENEW_STEPS}`
    case 'current':
      return 'Claude usage updates the next time Claude runs.'
  }
}
