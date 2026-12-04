import { isAiVaultAgent } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { collectAgentPaneConversations } from '@/lib/agent-session/identity/pane-agent-conversations'
import { canForkPaneSessionInCli } from '@/components/terminal-pane/session-fork/terminal-pane-cli-session-fork'
import type { AppState } from '@/store/types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'

/** The pane running the CLI conversation this tab shows, when that CLI can fork it into a copy. */
export function resolveTabCliForkPaneKey(
  state: AppState,
  tab: Pick<TerminalTab, 'id' | 'worktreeId'>
): string | null {
  const conversation = collectAgentPaneConversations(state, isAiVaultAgent, {
    runningAgentsOnly: true,
    tab: { worktreeId: tab.worktreeId, tabId: tab.id }
  }).find((candidate) => candidate.tabId === tab.id)
  return conversation && canForkPaneSessionInCli(state, conversation.paneKey)
    ? conversation.paneKey
    : null
}
