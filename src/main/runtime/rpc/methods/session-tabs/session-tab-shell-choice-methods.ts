import { defineMethod } from '../../core'
import { WorktreeTabSelector } from '#shared/rpc-contract/session-tabs/session-tabs-schemas-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const SESSION_TAB_SHELL_CHOICE_METHODS = [
  // The Windows shells a paired client may offer for a new terminal in this workspace.
  defineMethod({
    name: 'session.tabs.terminalShellChoices',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeTabSelector,
    handler: async (
      params,
      { runtime }
    ): Promise<RpcResultByMethod['session.tabs.terminalShellChoices']> => ({
      shells: await runtime.parts.launches.listMobileSessionTerminalShellChoices(params.worktree)
    })
  })
]
