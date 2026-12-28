import { normalizeUserAttention } from '#shared/program-status/user-attention'
import { TerminalSetUserAttention } from '#shared/rpc-contract/terminal/terminal-user-attention-params'
import { agentPaneWorkspace } from '../../../../agent-hooks/observations/agent-transition-detector'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { stripTerminalControl } from '#shared/terminal/protocol/escape/terminal-control-stripping'
import { defineMethod } from '../../core'

/** A hook or script asks for the person, or takes that back. Windows hear it on the pane's row; what no window does
 *  (the host's unread flag, a windowless host's phones, a client's parked mirror) starts here. */
export const TERMINAL_USER_ATTENTION_METHODS = [
  defineMethod({
    name: 'terminal.setUserAttention',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: TerminalSetUserAttention,
    handler: async (params, { runtime }): Promise<{ applied: boolean }> => {
      const paneKey = runtime.getLiveTerminalPaneKey(params.terminal)
      if (!paneKey) {
        throw new Error('terminal_handle_stale')
      }
      // `worktree ps` prints the label, so it may carry no escape.
      const label = stripTerminalControl(params.attention?.label ?? '')
      const attention = params.attention && normalizeUserAttention({ label, at: Date.now() })
      const applied = agentHookServer.setUserAttention(paneKey, attention ?? null)
      const [row] = agentHookServer.getStatusSnapshotForPane(paneKey)
      const { agents, events, phoneAlerts, sidebar } = runtime.parts
      if (
        !applied ||
        !attention ||
        !row?.worktreeId ||
        !agents.agentTransitions.isHostListPane(paneKey, row.worktreeId)
      ) {
        return { applied }
      }
      const workspace = agentPaneWorkspace(row.worktreeId, row.connectionId)
      sidebar.sidebarFacts?.sortStamps.noteUserAttention(workspace, paneKey)
      phoneAlerts.terminalAgentPhonePush.sendUserAttention(paneKey, workspace, attention)
      events.emitClientEvent({ type: 'terminalAgentAttention', worktreeId: row.worktreeId })
      return { applied }
    }
  })
]
