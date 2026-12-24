export const CLAUDE_SESSION_ACCOUNT_CAPABILITY = 'agent-session.claude-account-choice.v1' as const

export type ClaudeSessionAccount = { accountId: string | null }

export function isClaudeSessionAccount(value: unknown): value is ClaudeSessionAccount {
  return (
    typeof value === 'object' &&
    value !== null &&
    'accountId' in value &&
    (value.accountId === null ||
      (typeof value.accountId === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(value.accountId)))
  )
}

export type ClaudeSessionAccountSnapshot = {
  accountId: string | null | undefined
  pinned: boolean
  canChoose: boolean
  fence: number
  accounts: { id: string; label: string; number: number; available: boolean }[]
}
