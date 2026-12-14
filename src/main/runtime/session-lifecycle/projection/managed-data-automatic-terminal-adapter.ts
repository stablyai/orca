import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { ManagedDataAccountProvider } from '../../../../shared/agent-accounts/managed-account-types'
import { normalizeAgentProviderSession } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { managedDataPaneProfile } from '../../../managed-data-accounts/managed-data-pane-profiles'
import type { ManagedDataAccountService } from '../../../managed-data-accounts/service'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalLimit,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { AutomaticTerminalRuntime } from './automatic-terminal-adapters'

export type ManagedDataTerminalRuntime = Pick<
  AutomaticTerminalRuntime,
  'getPtyRecordForPaneKey' | 'paneOfPty' | 'getAgentStatusRowsForPane' | 'snapshotAgyHostPtys'
>

const isLocalLivePty = (pty?: RuntimePtyWorktreeRecord): pty is RuntimePtyWorktreeRecord =>
  Boolean(pty?.connected && pty.connectionId === null && !pty.isWsl && !pty.wslDistro)

/** Shared OpenCode 2 panes resume the same session on the next saved account; legacy per-profile
 *  panes and panes without a session ID keep `cannotFollow` so they stay on their launch store. */
export function createManagedDataAutomaticTerminalAdapter(
  provider: ManagedDataAccountProvider,
  agents: readonly TuiAgent[],
  limit: (row: AgentStatusIpcPayload, now: number) => AutomaticSwitchTerminalLimit | null,
  rt: ManagedDataTerminalRuntime,
  service: () => Pick<ManagedDataAccountService, 'list' | 'onChanged'> &
    Partial<Pick<ManagedDataAccountService, 'snapshot'>>
): AutomaticSwitchTerminalAdapter {
  const resumes = provider === 'opencode'
  const paneOf = (pty: RuntimePtyWorktreeRecord): AutomaticSwitchTerminalPane | null => {
    const paneKey = rt.paneOfPty(pty).paneKey
    if (!isLocalLivePty(pty) || isRemoteRuntimePtyId(pty.ptyId) || !paneKey) {
      return null
    }
    const row = rt
      .getAgentStatusRowsForPane(paneKey)
      .find((c) => agents.some((a) => a === c.agentType))
    const agent = agents.find((a) => a === row?.agentType)
    if (!row || !agent || row.structuredHost) {
      return null
    }
    const session = normalizeAgentProviderSession(row.providerSession) ?? null
    const profile = managedDataPaneProfile(pty.ptyId)
    const cannotFollow =
      !resumes || !session || !(profile?.provider === provider && profile.shared === true)
    return {
      agent,
      pty,
      paneKey,
      session,
      ...(cannotFollow ? { cannotFollow: true } : {})
    }
  }
  const hostAccount = () => {
    const current = service()
    return (current.snapshot ? current.snapshot(provider) : current.list(provider)).activeAccountId
  }
  return {
    agents,
    resumes,
    ...(resumes ? {} : { staysOnLaunchProfile: true as const }),
    limit,
    hostAccount,
    isAccountSpent: (accountId, cooldowns, now) =>
      resumes && accountId !== null && (cooldowns?.[accountId] ?? 0) > now,
    paneForKey: (paneKey) => {
      const pty = rt.getPtyRecordForPaneKey?.(paneKey)
      return pty ? paneOf(pty) : null
    },
    panes: async () => rt.snapshotAgyHostPtys().flatMap((pty) => paneOf(pty) ?? []),
    paneAccount: (pane) => {
      const profile = managedDataPaneProfile(pane.pty.ptyId)
      return profile?.provider === provider ? profile.accountId : undefined
    }
  }
}
