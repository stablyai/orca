import type { AgentSessionStatusSummary } from '../../../shared/agent-session/agent-session-wire'
import { dispatchFirstWorkRename } from './first-work-branch-rename-event'
import type { FirstWorkBranchRenameDeps } from './first-work-branch-rename-deps'

export function maybeAutoRenameWorkspaceOnFirstStructuredTurn(
  summary: AgentSessionStatusSummary,
  options: { replay: boolean },
  deps: FirstWorkBranchRenameDeps
): Promise<void> | undefined {
  if (options.replay || summary.status !== 'working') {
    return
  }
  return dispatchFirstWorkRename(
    {
      // Structured sessions use workspace identity rather than a terminal pane.
      paneKey: '',
      receivedAt: summary.statusStartedAt ?? Date.now(),
      tabId: undefined,
      worktreeId: summary.workspaceId,
      state: 'working',
      prompt: summary.latestPrompt,
      assistantMessage: undefined,
      isReplay: options.replay,
      agentType: summary.agent
    },
    deps
  )
}
