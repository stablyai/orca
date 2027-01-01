import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import {
  isCodexPaneAccountsWarm,
  peekCodexPaneAccount,
  warmCodexPaneAccounts
} from '../../../codex/configuration/homes/codex-pane-account-registry'
import type { AgentUsageLimitsDeps } from '../agent-usage-limits-contract'
import type { HostAutomaticSwitchAdapterDeps } from '../installation/automatic-switch-host-adapters'
import type { AccountPaneMoves } from './account-pane-moves'

/** What an automatic account switch reads and does about running terminals. */
export function automaticSwitchTerminals(
  {
    host,
    orchestration,
    records,
    ptyHost,
    sessions,
    output,
    screens,
    agents
  }: AgentUsageLimitsDeps,
  { claude, antigravity }: AccountPaneMoves
): HostAutomaticSwitchAdapterDeps['terminalRuntime'] {
  return {
    ptysById: records.ptysById,
    ptyController: () => ptyHost.ptyController,
    restartedClaudePanes: claude.restartedPanes,
    getClaudeSelectionEpoch: () => claude.selectionEpoch,
    agyTerminalNotes: antigravity.terminalNotes,
    agyPanePlans: () => antigravity.plans,
    handleByPtyId: records.handleByPtyId,
    claudeAgentTeams: orchestration.claudeAgentTeams,
    accounts: host.accounts,
    store: () => host.store ?? undefined,
    isReattachedPty: (pty) => output.outputSequences.reattachedAt(pty.ptyId) !== undefined,
    getPtyRecordForPaneKey: (paneKey) => records.getPtyRecordForPaneKey(paneKey) ?? undefined,
    paneOfPty: (pty) => records.paneOfPty(pty),
    listClaudePanes: () => claude.listPanes(),
    snapshotAgyHostPtys: () => antigravity.snapshotHostPtys(),
    claudePaneOf: (pty) => claude.paneOf(pty),
    codexPaneAccount: (ptyId) => peekCodexPaneAccount(ptyId),
    codexLaunchHome: () => {
      try {
        const codex = host.accounts.hostAccountSelection('codex')
        return codex && 'runtimeHomeService' in codex
          ? codex.runtimeHomeService.resolveHostCodexHomePathForLaunchReadOnly()
          : undefined
      } catch {
        return undefined
      }
    },
    readLiveTerminalScreenLines: (ptyId) =>
      screens.terminalScreens.readModelVisible(ptyId).then(
        (state) => state?.lines ?? null,
        () => null
      ),
    isCodexPaneAccountsWarm,
    warmCodexPaneAccounts,
    sleepingAgentSessionForPane: (worktreeId, paneKey) =>
      sessions.getWorkspaceSessionForWorktree(worktreeId)?.sleepingAgentSessionsByPaneKey?.[
        paneKey
      ],
    getAgentStatusRowsForPane: (paneKey) => agents.getAgentStatusRowsForPane(paneKey),
    getAgentStatusRowsForSessionId: (sessionId) =>
      agentHookServer.getProviderSessionSourceRowsForSessionId(sessionId),
    agyTerminalOf: (pty) => antigravity.terminalOf(pty),
    agyInFront: (ptyId, move) => antigravity.isInFront(ptyId, move),
    forgetAgyInvocation: (ptyId) => antigravity.forget(ptyId)
  }
}
