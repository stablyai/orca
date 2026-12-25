import { normalizeClaudeAccountBinding, type ClaudeAccountBinding } from './claude-account-binding'

type SessionAccountFields = {
  provider: string
  location: { wslDistro: string | null }
  claudeAccount?: unknown
}

/** The saved account one chat runs on in place of its project's or group's. Ids name this host's
 *  accounts, so a WSL chat (which follows its lane's selection) and other agents have none. */
export function sessionClaudeAccountBinding(
  record: SessionAccountFields | null | undefined
): ClaudeAccountBinding | null {
  if (!record || record.provider !== 'claude' || record.location.wslDistro !== null) {
    return null
  }
  return normalizeClaudeAccountBinding(record.claudeAccount)
}

/** Whether a chat at this location may name an account of its own. */
export function takesSessionClaudeAccount(
  provider: string,
  location: { wslDistro: string | null }
): boolean {
  return provider === 'claude' && location.wslDistro === null
}
