import type { Translate } from '@/i18n/use-translate'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { getAgentRowPrimaryText } from '#shared/agent-status/presentation/agent-row-primary-text'
import { UNNAMED_THREAD_HOME } from '#shared/folder-workspaces/thread-home'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import type { Worktree } from '#shared/worktree/types'

type NamedWorktree = Pick<Worktree, 'repoId' | 'displayName' | 'pendingFirstAgentMessageRename'>

/** Whether a thread without a project still has the name it started with. */
export function isUnnamedThread(worktree: NamedWorktree, t: Translate): boolean {
  return (
    worktree.pendingFirstAgentMessageRename !== false &&
    isThreadHomeWorktree(worktree) &&
    (worktree.displayName === UNNAMED_THREAD_HOME ||
      worktree.displayName === t('threads.untitled', 'New thread'))
  )
}

/** The first message the agent still remembers: a later "yes" does not say what a thread is about. */
export function firstAgentMessage(
  entry: Pick<AgentStatusEntry, 'prompt' | 'orchestration' | 'stateHistory'>
): string {
  for (const { prompt } of entry.stateHistory) {
    const text = getAgentRowPrimaryText({ prompt })
    if (text) {
      return text
    }
  }
  return getAgentRowPrimaryText(entry)
}

/** What an agent calls its thread until a name is generated; a chat with no message yet has none. */
export function agentThreadName(
  entry: Pick<
    AgentStatusEntry,
    'paneKey' | 'agentType' | 'prompt' | 'orchestration' | 'stateHistory'
  >
): string | null {
  return (
    firstAgentMessage(entry) ||
    (chatPaneKeySessionId(entry.paneKey) ? null : formatAgentTypeLabel(entry.agentType))
  )
}
