// The name a worker shows in Orca: its chat's saved name or its terminal tab's rename, never a Task title.
import { parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession,
  type AgentSessionRecordReader
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

export type BotTreeNameRuntime = {
  getWorkspaceSessionForWorktree(worktreeId: string): {
    tabsByWorktree: Record<string, readonly { id: string; customTitle?: string | null }[]>
  } | null
}

export function botTreeWorkerName(
  runtime: BotTreeNameRuntime,
  worker: { sessionId: string | null; paneKey: string | null; worktreeId: string | null },
  store: Pick<AgentSessionRecordReader, 'getRecord'> | null = readAgentSessionRecordStore()
): string | null {
  if (worker.sessionId) {
    const chat = resolveLineageRunningSession(store, worker.sessionId)
    return chat.kind === 'unverifiable' ? null : chat.record.conversationName?.trim() || null
  }
  const tabId = worker.paneKey ? parsePaneKey(worker.paneKey)?.tabId : undefined
  if (!tabId || !worker.worktreeId) {
    return null
  }
  const tabs = runtime.getWorkspaceSessionForWorktree(worker.worktreeId)?.tabsByWorktree[
    worker.worktreeId
  ]
  return tabs?.find((tab) => tab.id === tabId)?.customTitle?.trim() || null
}
