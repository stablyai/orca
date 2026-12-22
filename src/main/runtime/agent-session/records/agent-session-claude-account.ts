import type { ClaudeAccountBinding } from '../../../../shared/agent-accounts/claude/claude-account-binding'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

export type ClaudeAccountCommand =
  | { kind: 'claude-account'; account: ClaudeAccountBinding | null; now: number }
  | { kind: 'claude-account-repick-settled'; pick: number }

export function applyClaudeAccount(
  record: AgentSessionRecord,
  command: ClaudeAccountCommand
): AgentSessionRecord {
  if (command.kind === 'claude-account-repick-settled') {
    const { claudeAccountRepick: owed, ...rest } = record
    return owed === command.pick ? rest : record
  }
  const { claudeAccount: _previous, ...rest } = record
  const pick = (typeof record.claudeAccountPicks === 'number' ? record.claudeAccountPicks : 0) + 1
  return {
    ...rest,
    claudeAccountPicks: pick,
    claudeAccountRepick: pick,
    updatedAt: command.now,
    ...(command.account ? { claudeAccount: command.account } : {})
  }
}
