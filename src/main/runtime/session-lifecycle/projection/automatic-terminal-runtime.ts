import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import type { CooldownStore } from '../../terminal/recovery/terminal-usage-limit-cooldown'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'
import type * as paneAccounts from '../../terminal/identity/terminal-pane-account-match'

export type PaneRecord = {
  pty: RuntimePtyWorktreeRecord
  session: AgentProviderSessionMetadata | null
}
type RestartedClaudeEntry = {
  session: AgentProviderSessionMetadata
  accountId: string | null | undefined
}
type AgyNote = { account: string; conversationId: string | null; exit: () => void; inferred?: true }

export type AutomaticTerminalRuntime = {
  readonly ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  readonly ptyController: () => RuntimePtyController | null
  readonly restartedClaudePanes: Map<string, RestartedClaudeEntry>
  readonly getClaudeSelectionEpoch: () => number
  readonly agyTerminalNotes: Map<string, AgyNote>
  readonly agyPanePlans: () => Promise<unknown>
  readonly handleByPtyId: ReadonlyMap<string, string>
  readonly claudeAgentTeams: { holdsHandle(handle: string): boolean }
  readonly accounts: {
    getClaudeAccountsSnapshot(mode?: 'folders'): ClaudeRateLimitAccountsState
  }
  readonly store: () =>
    | CooldownStore<
        Partial<
          Pick<
            GlobalSettings,
            | 'activeClaudeManagedAccountId'
            | 'activeClaudeManagedAccountIdsByRuntime'
            | 'claudeManagedAccounts'
          >
        >
      >
    | undefined
  isReattachedPty(pty: RuntimePtyWorktreeRecord): boolean
  getPtyRecordForPaneKey?(paneKey: string): RuntimePtyWorktreeRecord | undefined
  paneOfPty(pty: RuntimePtyWorktreeRecord | undefined): { paneKey: string | null }
  listClaudePanes(): readonly PaneRecord[]
  snapshotAgyHostPtys(): readonly RuntimePtyWorktreeRecord[]
  claudePaneOf(pty: RuntimePtyWorktreeRecord): PaneRecord | null
  getAgentStatusRowsForPane(paneKey: string): readonly AgentStatusIpcPayload[]
  getAgentStatusRowsForSessionId?(sessionId: string): readonly AgentStatusIpcPayload[]
  agyTerminalOf(pty: RuntimePtyWorktreeRecord): PaneRecord | null
  agyInFront(ptyId: string): Promise<boolean | 'unchecked' | 'team'>
  forgetAgyInvocation(ptyId: string): void
  readonly persistedPaneAccounts?: paneAccounts.PersistedPaneAccountOps
}
