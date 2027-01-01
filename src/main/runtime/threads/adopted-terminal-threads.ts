import type { ThreadRecord } from '#shared/threads/thread-record'
import { rowConversationOwners } from '../../ai-vault/structured-sessions/history-row-ownership-lookup'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readThreadTabs, threadStillRuns, type ThreadTabs } from './thread-tabs'
import type { ThreadsDeps } from './threads-contract'

/** For one pass over the records: whether a chat holds a thread's conversation now, and no terminal has it open. */
export function adoptedTerminalCheck(
  deps: Pick<ThreadsDeps, 'host' | 'agents' | 'records'>
): (record: ThreadRecord) => boolean {
  const store = getStructuredAgentSessionHost()?.deps.store
  if (!store) {
    return () => false
  }
  const ownersOf = rowConversationOwners(store)
  let tabs: ThreadTabs | undefined
  return (record) => {
    const { workspace, agent, provider } = record
    if (!provider || !ownersOf(agent, provider).some((chat) => chat.workspaceId === workspace)) {
      return false
    }
    tabs ??= readThreadTabs(deps)
    return (
      !tabs.isShown(record) && tabs.panesOf(record).length === 0 && !threadStillRuns(deps, record)
    )
  }
}
