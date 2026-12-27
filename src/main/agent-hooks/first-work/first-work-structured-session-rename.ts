import {
  AGENT_STATUS_MAX_FIELD_LENGTH,
  normalizePromptField
} from '../../../shared/agent-status/contracts/agent-status-field-normalization'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { AgentSessionStatusSummary } from '../../../shared/agent-session/agent-session-wire'
import {
  maybeAutoRenameBranchOnFirstWork,
  type FirstWorkBranchRenameDeps
} from './first-work-branch-rename'

export function maybeAutoRenameWorkspaceOnFirstStructuredTurn(
  summary: AgentSessionStatusSummary,
  options: { replay: boolean },
  deps: FirstWorkBranchRenameDeps
): Promise<void> | undefined {
  if (summary.status !== 'working') {
    return
  }
  // A leading attachment can use up the entire status preview. Read only for an eligible rename.
  const preview = summary.latestPrompt
  const clipped = preview.length >= AGENT_STATUS_MAX_FIELD_LENGTH - 1 && preview.includes('@')
  return maybeAutoRenameBranchOnFirstWork(
    {
      // Structured sessions use workspace identity rather than a terminal pane.
      paneKey: '',
      tabId: undefined,
      worktreeId: summary.workspaceId,
      state: 'working',
      prompt: preview,
      readFullPrompt: clipped
        ? async () => {
            const full = await getStructuredAgentSessionHost()?.reads.latestPrompt(
              summary.sessionId
            )
            return full && normalizePromptField(full) === preview ? full : ''
          }
        : undefined,
      assistantMessage: undefined,
      isReplay: options.replay,
      agentType: summary.agent
    },
    deps
  )
}
