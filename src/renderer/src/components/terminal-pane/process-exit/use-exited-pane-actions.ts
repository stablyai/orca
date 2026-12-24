import { useCallback } from 'react'
import { resolveTerminalProcessExitRestartStartup } from './terminal-process-exit-restart'
import { restartPaneAgent } from '@/lib/agent-session/resume/pane-agent-restart'
import type {
  PaneAgentRestartMode,
  PaneAgentRestartResult
} from '../../../../../shared/native-chat/agent-presence/pane-agent-restart-contract'
import type { PaneProcessExit } from './pane-process-exit'
import type { TerminalPaneCloseController } from '../layout/close/use-terminal-pane-close-actions'
import type { usePaneProcessRestart } from '../process-exit/use-pane-process-restart'

export function useExitedPaneActions({
  clearPaneProcessExit,
  executeClosePane,
  setPaneProcessExitsByPaneId,
  handleRestartPane
}: Pick<
  TerminalPaneCloseController,
  'clearPaneProcessExit' | 'executeClosePane' | 'setPaneProcessExitsByPaneId'
> & {
  handleRestartPane: ReturnType<typeof usePaneProcessRestart>['handleRestartPane']
}) {
  const handleRestartExitedPane = useCallback(
    (processExit: PaneProcessExit) => {
      // Why no agent fallback: a null startup means a plain shell; account switches restart via their own path.
      handleRestartPane(processExit.paneId, resolveTerminalProcessExitRestartStartup(processExit), {
        focus: true
      })
    },
    [handleRestartPane]
  )

  // The pane's terminal ended under its agent: start that agent again in it, resumed or fresh.
  const handleRestartExitedPaneAgent = useCallback(
    async (
      processExit: PaneProcessExit,
      mode: PaneAgentRestartMode
    ): Promise<PaneAgentRestartResult> => {
      const ended = processExit.endedAgent
      if (!ended) {
        return { ok: false, reason: 'no_launch_command' }
      }
      const result = await restartPaneAgent({
        paneKey: ended.paneKey,
        mode,
        agent: ended.agent,
        sessionId: mode === 'resume' ? ended.sessionId : null,
        transcriptPath: null
      })
      if (result.ok) {
        clearPaneProcessExit(processExit.paneId)
      }
      return result
    },
    [clearPaneProcessExit]
  )

  const handleCloseExitedPane = useCallback(
    (processExit: PaneProcessExit) => {
      if (processExit.reason === 'input-closed') {
        // Its program may still run, so closing the notice must not end it.
        setPaneProcessExitsByPaneId((current) =>
          current[processExit.paneId] === processExit
            ? { ...current, [processExit.paneId]: { ...processExit, dismissed: true } }
            : current
        )
        return
      }
      clearPaneProcessExit(processExit.paneId)
      executeClosePane(processExit.paneId, 'user')
    },
    [clearPaneProcessExit, executeClosePane, setPaneProcessExitsByPaneId]
  )
  return { handleRestartExitedPane, handleRestartExitedPaneAgent, handleCloseExitedPane }
}
