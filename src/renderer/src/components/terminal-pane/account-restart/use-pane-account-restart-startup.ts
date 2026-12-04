import { useCallback } from 'react'
import { useAppStore } from '../../../store'
import {
  buildPaneAccountRestartStartup,
  refuseWindowsCodexAccountRestart
} from '@/lib/agent-session/accounts/agent-account-restart-startup'
import type { TerminalPaneCloseController } from '../layout/close/use-terminal-pane-close-actions'
import type { AccountRestartAgent } from '@/store/terminals/terminal-contracts'

export function usePaneAccountRestartStartup({
  tabId,
  worktreeId
}: Pick<TerminalPaneCloseController, 'tabId' | 'worktreeId'>) {
  const buildAccountRestartStartup = useCallback(
    (agent: AccountRestartAgent, leafId: string, ptyId: string) => {
      const state = useAppStore.getState()
      const tab = state.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
      if (tab && refuseWindowsCodexAccountRestart(agent, state, tab, ptyId)) {
        return null
      }
      return buildPaneAccountRestartStartup(agent, {
        tabId,
        worktreeId,
        leafId,
        shellOverride: tab?.shellOverride
      })
    },
    [tabId, worktreeId]
  )
  return { buildAccountRestartStartup }
}
