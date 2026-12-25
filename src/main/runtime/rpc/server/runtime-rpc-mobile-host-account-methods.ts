/** Provider accounts on the host that runs the chats and terminals using them. */
export const MOBILE_HOST_ACCOUNT_RPC_METHODS = [
  // Saved agy accounts belong to the host whose chats run agy.
  'accounts.antigravityList',
  'accounts.antigravitySelect',
  // A terminal's Claude account is read and moved on the host that runs it.
  'accounts.moveClaudeSession',
  'accounts.claudeSessionAccount'
] as const
