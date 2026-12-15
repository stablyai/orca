import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { ManagedDataAccountProvider } from '../../../../shared/agent-accounts/managed-account-types'
import { normalizeAgentProviderSession } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { managedDataPaneProfile } from '../../../managed-data-accounts/managed-data-pane-profiles'
import { createSharedOpenCodeAccountHistory } from '../../../managed-data-accounts/opencode-account-runtime'
import { isSharedOpenCodeAccount } from '../../../managed-data-accounts/opencode-shared-store'
import type { ManagedDataAccountService } from '../../../managed-data-accounts/service'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalLimit,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { readAgentPaneForeground } from './agent-pane-foreground-read'
import type { AutomaticTerminalRuntime } from './automatic-terminal-adapters'

export type ManagedDataTerminalRuntime = Pick<
  AutomaticTerminalRuntime,
  'getPtyRecordForPaneKey' | 'paneOfPty' | 'getAgentStatusRowsForPane' | 'snapshotAgyHostPtys'
> &
  Partial<
    Pick<AutomaticTerminalRuntime, 'ptyController' | 'ptysById' | 'getAgentStatusRowsForSessionId'>
  >

/** Subscribes to managed-account changes so waiting OpenCode terminals wake when an account becomes available. */
export function subscribeOpenCodeTerminalAvailability(
  notifyAvailabilityChanged: (providers: readonly ['opencode']) => void,
  service: () => Pick<ManagedDataAccountService, 'onChanged'>
): () => void {
  return service().onChanged(() => notifyAvailabilityChanged(['opencode']))
}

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
    Partial<Pick<ManagedDataAccountService, 'snapshot'>>,
  now: () => number = Date.now
): AutomaticSwitchTerminalAdapter {
  const resumes = provider === 'opencode'
  const sharedHistory = resumes ? createSharedOpenCodeAccountHistory(service, now) : null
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
  let watched: ReturnType<typeof service> | null = null
  let unwatch: (() => void) | null = null
  let cachedState: ReturnType<ManagedDataAccountService['list']> | undefined
  const hostState = () => {
    const current = service()
    if (current !== watched) {
      unwatch?.()
      watched = current
      cachedState = undefined
      unwatch = current.onChanged(() => {
        cachedState = undefined
      })
    }
    if (cachedState === undefined) {
      cachedState = current.snapshot ? current.snapshot(provider) : current.list(provider)
    }
    return cachedState
  }
  const hostAccount = () => hostState().activeAccountId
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
    ...(rt.ptysById
      ? {
          ptyIds: function* (): Iterable<string> {
            for (const [ptyId, pty] of rt.ptysById!) {
              if (isLocalLivePty(pty) && !isRemoteRuntimePtyId(ptyId)) {
                yield ptyId
              }
            }
          }
        }
      : {}),
    ...(rt.getAgentStatusRowsForSessionId
      ? {
          sessionRowPaneKeys: (sessionId: string): string[] =>
            rt.getAgentStatusRowsForSessionId!(sessionId)
              .filter(
                (row) =>
                  agents.some((a) => a === row.agentType) &&
                  !row.structuredHost &&
                  row.providerSession?.id === sessionId
              )
              .map((row) => row.paneKey)
        }
      : {}),
    panes: async () => rt.snapshotAgyHostPtys().flatMap((pty) => paneOf(pty) ?? []),
    paneAccount: (pane) => {
      const profile = managedDataPaneProfile(pane.pty.ptyId)
      if (profile?.provider !== provider) {
        return undefined
      }
      if (sharedHistory && profile.shared === true) {
        const row = rt
          .getAgentStatusRowsForPane(pane.paneKey)
          .find((c) => agents.some((a) => a === c.agentType))
        const turnAt = row?.mainAgent?.stateStartedAt ?? row?.stateStartedAt
        if (typeof turnAt === 'number' && Number.isFinite(turnAt)) {
          return sharedHistory.activeAt(turnAt)
        }
      }
      return profile.accountId
    },
    ...(resumes
      ? {
          paneStillMoves: async (pane: AutomaticSwitchTerminalPane) => {
            const state = hostState()
            const active = state.accounts.find((a) => a.id === state.activeAccountId)
            if (!active || !isSharedOpenCodeAccount(active)) {
              return false
            }
            const current = rt.getPtyRecordForPaneKey?.(pane.paneKey)
            const currentPane =
              current?.connected && current.ptyId === pane.pty.ptyId ? paneOf(current) : null
            if (
              !currentPane ||
              currentPane.cannotFollow ||
              !pane.session ||
              currentPane.session?.id !== pane.session.id
            ) {
              return false
            }
            return rt.ptyController
              ? (await readAgentPaneForeground(rt.ptyController(), pane.pty.ptyId, agents)) === true
              : true
          }
        }
      : {})
  }
}
