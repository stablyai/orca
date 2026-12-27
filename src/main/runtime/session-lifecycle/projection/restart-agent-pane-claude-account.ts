import { heldLaunchConfig } from '../../terminal/launch/launch-evidence'
import { getClaudeAccountChoiceForPty } from '../../../claude-accounts/claude-pinned-pty-registry'
import { isPinnableClaudeAccountId } from '#shared/claude/project-claude-account-preference'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

type ClaudeAccountLaunch = { launchConfig?: { claudeAccountId?: string | null } | null }

function accountIdFor(pty: RuntimePtyWorktreeRecord, agent: string): string | undefined {
  if (agent !== 'claude') {
    return undefined
  }
  return heldLaunchConfig(pty, agent)?.claudeAccountId ?? getClaudeAccountChoiceForPty(pty.ptyId)
}

export function resumeRequest<S extends { agent: string }, P>(
  pty: RuntimePtyWorktreeRecord,
  session: S,
  providerSession: P,
  launchConfig: RuntimePtyWorktreeRecord['launchConfig']
) {
  const claudeAccountId = accountIdFor(pty, session.agent)
  return {
    ...session,
    providerSession,
    // Why over the record's own account: a restart stays on the account the pane runs on.
    launchConfig:
      launchConfig && claudeAccountId
        ? { ...launchConfig, claudeAccountId }
        : (launchConfig ?? undefined),
    ...(claudeAccountId ? { claudeAccountId } : {})
  }
}

function withAccount<T extends ClaudeAccountLaunch>(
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
function accountRemoved(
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

export function settleLaunch(
  pty: RuntimePtyWorktreeRecord,
  session: { agent: string; providerSession: unknown },
  store: { getSettings(): { claudeManagedAccounts?: readonly { id: string }[] } } | null | undefined
) {
  return <T extends ClaudeAccountLaunch>(launch: T | null): T | null => {
    try {
      const fresh = launch && !session.providerSession
      const settled = fresh ? withAccount(launch, pty, session.agent) : launch
      return settled && !accountRemoved(pty, settled, store?.getSettings()) ? settled : null
    } catch {
      return null
    }
  }
}
