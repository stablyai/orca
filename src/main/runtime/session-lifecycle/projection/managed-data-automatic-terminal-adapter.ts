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

/** Profiles keep a conversation's login and history in one store, so a limited pane never moves:
 *  its limit only starts the switch, and new terminals launch on the next profile. */
export function createManagedDataAutomaticTerminalAdapter(
  provider: ManagedDataAccountProvider,
  agents: readonly TuiAgent[],
  limit: (row: AgentStatusIpcPayload, now: number) => AutomaticSwitchTerminalLimit | null,
  rt: ManagedDataTerminalRuntime,
  service: () => Pick<ManagedDataAccountService, 'list' | 'onChanged'>
): AutomaticSwitchTerminalAdapter {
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
    return {
      agent,
      pty,
      paneKey,
      session: normalizeAgentProviderSession(row.providerSession) ?? null,
      cannotFollow: true
    }
  }
  // The profile list is a file read; reread it only after the service reports a change.
  let watched: ReturnType<typeof service> | undefined
  let active: { id: string | null } | undefined
  const hostAccount = () => {
    const current = service()
    if (current !== watched) {
      watched = current
      active = undefined
      current.onChanged(() => {
        active = undefined
      })
    }
    // Boxed so the user's own store (null) stays cached too.
    active ??= { id: current.list(provider).activeAccountId }
    return active.id
  }
  return {
    agents,
    resumes: false,
    staysOnLaunchProfile: true,
    limit,
    hostAccount,
    isAccountSpent: () => false,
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
