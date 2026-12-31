/** The credentials that outrank a saved account's login, in the order Claude prefers them. */
export const CLAUDE_OVERRIDING_CREDENTIALS = [
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN'
] as const

export type ClaudeOverridingCredential = (typeof CLAUDE_OVERRIDING_CREDENTIALS)[number]

export function claudeAccountOverrideText(
  credential: ClaudeOverridingCredential,
  email: string
): string {
  return `Claude used ${credential} instead of your saved account ${email}. To use the account, remove ${credential} from your shell or Claude settings.`
}
