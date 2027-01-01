import type { ClosedThread } from '../../../../src/shared/threads/thread-wire'
import type { HomeAgentEntry } from '../../worktree/catalog/home-worktree-info'
import type { ClosedThreadRow } from './row-thread'

/** A closed thread's row data, shaped as the agent it was, so every view and the search read it alike. */
function closedThreadEntry(
  thread: ClosedThread,
  executionHost?: HomeAgentEntry['executionHost']
): HomeAgentEntry {
  return {
    worktreeId: thread.worktreeId,
    workspaceName: thread.workspaceName,
    repo: thread.projectName ?? '',
    branch: '',
    agent: {
      paneKey: `closed:${thread.id}`,
      parentPaneKey: null,
      state: 'done',
      agentType: thread.agent,
      prompt: '',
      taskTitle: null,
      displayName: null,
      conversationName: thread.title,
      lastAssistantMessage: null,
      toolName: null,
      toolInput: null,
      interrupted: false,
      stateStartedAt: thread.at,
      updatedAt: thread.at
    },
    ...(thread.pullRequest ? { pullRequest: thread.pullRequest } : {}),
    ...(executionHost ? { executionHost } : {})
  }
}

const rows = new WeakMap<ClosedThread, ClosedThreadRow>()

/** One row for as long as the reply that brought it stands, so a read that changed nothing changes no row. */
export function closedThreadRow(
  thread: ClosedThread,
  executionHost?: HomeAgentEntry['executionHost']
): ClosedThreadRow {
  const kept = rows.get(thread)
  const on = kept?.entry.executionHost
  if (kept && on?.id === executionHost?.id && on?.label === executionHost?.label) {
    return kept
  }
  const row = { thread, entry: closedThreadEntry(thread, executionHost) }
  rows.set(thread, row)
  return row
}
