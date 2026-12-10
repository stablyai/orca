import { heldLaunchConfig } from '../../terminal/launch/launch-evidence'
import { getClaudeAccountChoiceForPty } from '../../../claude-accounts/claude-pinned-pty-registry'
import { isPinnableClaudeAccountId } from '../../../../shared/claude/project-claude-account-preference'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

type ClaudeAccountLaunch = { launchConfig?: { claudeAccountId?: string | null } | null }

export function accountIdFor(pty: RuntimePtyWorktreeRecord, agent: string): string | undefined {
  if (agent !== 'claude') {
    return undefined
  }
  return heldLaunchConfig(pty, agent)?.claudeAccountId ?? getClaudeAccountChoiceForPty(pty.ptyId)
}

export function resumeAccount(
  pty: RuntimePtyWorktreeRecord,
  agent: string
): { claudeAccountId?: string } {
  const claudeAccountId = accountIdFor(pty, agent)
  return claudeAccountId ? { claudeAccountId } : {}
}

export function withAccount<T extends ClaudeAccountLaunch>(
  fresh: T,
  pty: RuntimePtyWorktreeRecord,
  agent: string
): T {
  const claudeAccountId = accountIdFor(pty, agent)
  return claudeAccountId && fresh.launchConfig
    ? { ...fresh, launchConfig: { ...fresh.launchConfig, claudeAccountId } }
    : fresh
}

/** The spawn refuses a removed account, but only after the stop; WSL spawns ignore it. */
export function accountRemoved(
  pty: RuntimePtyWorktreeRecord,
  resume: ClaudeAccountLaunch | null,
  settings: { claudeManagedAccounts?: readonly { id: string }[] } | undefined
): boolean {
  const accountId = resume?.launchConfig?.claudeAccountId
  return (
    !pty.isWsl &&
    isPinnableClaudeAccountId(accountId) &&
    !settings?.claudeManagedAccounts?.some((account) => account.id === accountId)
  )
}
