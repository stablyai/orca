import { normalizeUserAttention } from '#shared/program-status/user-attention'
import { TerminalSetUserAttention } from '#shared/rpc-contract/terminal/terminal-user-attention-params'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { stripTerminalControl } from '#shared/terminal/protocol/escape/terminal-control-stripping'
import { defineMethod } from '../../core'

/** A hook or script asks for the person, or takes that back. Windows and clients hear it on the pane's row. */
export const TERMINAL_USER_ATTENTION_METHODS = [
  defineMethod({
    name: 'terminal.setUserAttention',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: TerminalSetUserAttention,
    handler: async (params, { runtime }): Promise<{ applied: boolean }> => {
      const paneKey = runtime.parts.records.getLiveTerminalPaneKey(params.terminal)
      if (!paneKey) {
        throw new Error('terminal_handle_stale')
      }
      // `worktree ps` prints the label, so it may carry no escape.
      const label = stripTerminalControl(params.attention?.label ?? '')
      const attention = params.attention && normalizeUserAttention({ label, at: Date.now() })
      return { applied: agentHookServer.setUserAttention(paneKey, attention ?? null) }
    }
  })
]
